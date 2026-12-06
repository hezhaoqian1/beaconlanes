import { getItemDefinition } from '../data/items.ts';
import type {
  EntityId,
  SimEvent,
  SimWorldView,
  SkillSlot,
  ZoneEffectState,
} from '../sim/contracts.ts';

export type AudioCueKind =
  | 'player_hit'
  | 'unit_hit'
  | 'skill_q'
  | 'skill_w'
  | 'skill_e'
  | 'skill_r'
  | 'last_hit'
  | 'kill'
  | 'level_up'
  | 'tower_destroyed'
  | 'tower_critical'
  | 'tower_repaired'
  | 'tower_upgraded'
  | 'tower_rebuild_started'
  | 'tower_rebuilt'
  | 'item_bought'
  | 'item_crafted'
  | 'item_sold'
  | 'doctrine_selected'
  | 'boss_spawned'
  | 'boss_slain'
  | 'beast_awakened'
  | 'beast_slain'
  | 'beacon_under_attack'
  | 'hero_downed'
  | 'hero_revived'
  | 'item_lifeline_proc'
  | 'item_unyielding_proc'
  | 'ui_volume_preview'
  | 'lane_leak'
  | 'sanctuary_cast'
  | 'sanctuary_deflect'
  | 'sanctuary_clutch_save'
  | 'sanctuary_bloom'
  | 'ironwall_q_refund'
  | 'ironwall_rock_wave'
  | 'ironwall_r_cast'
  | 'ironwall_r_tremor'
  | 'ironwall_r_detonate'
  | 'windplume_pierce_shot'
  | 'windplume_r_snipe'
  | 'starspark_r_telegraph'
  | 'starspark_r_impact'
  | 'starspark_chain_detonate'
  | 'tidebreaker_q2_execute'
  | 'tidebreaker_w_burst'
  | 'tidebreaker_r_cleave'
  | 'tidebreaker_r_shatter'
  | 'duskbell_chime_burst'
  | 'duskbell_q_wave'
  | 'duskbell_e_silence'
  | 'duskbell_r_sanctuary'
  | 'wayweaver_q_bind'
  | 'wayweaver_w_banner'
  | 'wayweaver_e_pull'
  | 'wayweaver_r_array'
  | 'nightswallow_q_double'
  | 'nightswallow_w_reset'
  | 'nightswallow_e_veil'
  | 'nightswallow_r_execute'
  | 'altar_ally_captured'
  | 'altar_enemy_captured'
  | 'altar_skylance'
  | 'altar_contested'
  | 'enemy_channel_alert'
  | 'enemy_channel_interrupt'
  | 'boss_danger_telegraph'
  | 'boss_crown_shatter'
  | 'prep_countdown'
  | 'ult_ready'
  | 'wave_start'
  | 'victory'
  | 'defeat';

export type AlertAudioCueKind =
  | 'boss_spawned'
  | 'beast_awakened'
  | 'beacon_under_attack'
  | 'tower_critical'
  | 'hero_revived'
  | 'item_lifeline_proc'
  | 'item_unyielding_proc'
  | 'ui_volume_preview'
  | 'lane_leak'
  | 'sanctuary_cast'
  | 'sanctuary_deflect'
  | 'sanctuary_clutch_save'
  | 'sanctuary_bloom'
  | 'ironwall_q_refund'
  | 'ironwall_rock_wave'
  | 'ironwall_r_cast'
  | 'ironwall_r_tremor'
  | 'ironwall_r_detonate'
  | 'windplume_pierce_shot'
  | 'windplume_r_snipe'
  | 'starspark_r_telegraph'
  | 'starspark_r_impact'
  | 'starspark_chain_detonate'
  | 'tidebreaker_q2_execute'
  | 'tidebreaker_w_burst'
  | 'tidebreaker_r_cleave'
  | 'tidebreaker_r_shatter'
  | 'duskbell_chime_burst'
  | 'duskbell_q_wave'
  | 'duskbell_e_silence'
  | 'duskbell_r_sanctuary'
  | 'wayweaver_q_bind'
  | 'wayweaver_w_banner'
  | 'wayweaver_e_pull'
  | 'wayweaver_r_array'
  | 'nightswallow_q_double'
  | 'nightswallow_w_reset'
  | 'nightswallow_e_veil'
  | 'nightswallow_r_execute'
  | 'altar_ally_captured'
  | 'altar_enemy_captured'
  | 'altar_skylance'
  | 'altar_contested'
  | 'enemy_channel_alert'
  | 'enemy_channel_interrupt'
  | 'boss_danger_telegraph'
  | 'boss_crown_shatter'
  | 'prep_countdown'
  | 'ult_ready';

export interface AudioCue {
  kind: AudioCueKind;
  /** Relative cue intensity in (0, 1] before master gain. */
  gain: number;
  /** Scheduling priority (higher survives per-frame polyphony capping). */
  priority: number;
  /** Deterministic pitch multiplier around 1.0 to keep repeated cues organic. */
  pitch: number;
  /** Simulation tick from the originating event. */
  tick: number;
}

export const AUDIO_PREFS_STORAGE_KEY = 'beaconlanes:audio:v1';

export interface AudioPrefs {
  readonly volumePct: number;
  readonly muted: boolean;
}

export interface AudioStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface SoundEngineOptions {
  /** Master output gain in [0, 1]. Defaults to 0.25. */
  masterVolume?: number;
  /** Optional factory override (useful for tests without browser globals). */
  createAudioContext?: () => AudioContext | null;
  /** When true, loads and persists mute & volumePct via storage (localStorage by default). */
  persist?: boolean;
  /** Optional storage override used when `persist` is enabled. */
  storage?: AudioStorageLike | null;
}

function getDefaultAudioStorage(): AudioStorageLike | null {
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

export function loadAudioPrefs(
  storage: AudioStorageLike | null = getDefaultAudioStorage(),
): AudioPrefs {
  const fallback: AudioPrefs = { volumePct: 100, muted: false };
  if (!storage) {
    return fallback;
  }
  try {
    const raw = storage.getItem(AUDIO_PREFS_STORAGE_KEY);
    if (!raw) {
      return fallback;
    }
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return fallback;
    }
    const rec = parsed as Record<string, unknown>;
    const rawPct = typeof rec.volumePct === 'number' && Number.isFinite(rec.volumePct)
      ? Math.round(clamp(rec.volumePct, 0, 100))
      : 100;
    return {
      volumePct: rawPct,
      muted: Boolean(rec.muted),
    };
  } catch {
    return fallback;
  }
}

export function saveAudioPrefs(
  prefs: AudioPrefs,
  storage: AudioStorageLike | null = getDefaultAudioStorage(),
): boolean {
  if (!storage) {
    return false;
  }
  try {
    const clean: AudioPrefs = {
      volumePct: Math.round(clamp(Number.isFinite(prefs.volumePct) ? prefs.volumePct : 100, 0, 100)),
      muted: Boolean(prefs.muted),
    };
    storage.setItem(AUDIO_PREFS_STORAGE_KEY, JSON.stringify(clean));
    return true;
  } catch {
    return false;
  }
}

const DEFAULT_MASTER_VOLUME = 0.25;
const MAX_CUES_PER_FRAME = 5;
const SOFT_VOICE_CAP = 10;
const HARD_VOICE_CAP = 14;
const HIGH_PRIORITY_THRESHOLD = 75;
const CRITICAL_PRIORITY_THRESHOLD = 100;
const ENV_FLOOR = 0.0001;

const CUE_COOLDOWN_SECONDS: Readonly<Record<AudioCueKind, number>> = {
  unit_hit: 0.11,
  player_hit: 0.065,
  kill: 0.09,
  last_hit: 0.08,
  skill_q: 0.07,
  skill_w: 0.08,
  skill_e: 0.08,
  skill_r: 0.15,
  level_up: 0.4,
  tower_destroyed: 0.3,
  tower_critical: 3.2,
  tower_repaired: 0.16,
  tower_upgraded: 0.22,
  tower_rebuild_started: 0.25,
  tower_rebuilt: 0.35,
  item_bought: 0.09,
  item_crafted: 0.14,
  item_sold: 0.1,
  doctrine_selected: 0.35,
  boss_spawned: 1.0,
  boss_slain: 0.5,
  beast_awakened: 1.0,
  beast_slain: 0.4,
  beacon_under_attack: 3.8,
  hero_downed: 0.6,
  hero_revived: 0.5,
  item_lifeline_proc: 1.0,
  item_unyielding_proc: 1.0,
  ui_volume_preview: 0.14,
  lane_leak: 5.5,
  sanctuary_cast: 0.25,
  sanctuary_deflect: 0.18,
  sanctuary_clutch_save: 0.25,
  sanctuary_bloom: 0.3,
  ironwall_q_refund: 0.22,
  ironwall_rock_wave: 0.28,
  ironwall_r_cast: 0.3,
  ironwall_r_tremor: 0.24,
  ironwall_r_detonate: 0.3,
  windplume_pierce_shot: 0.16,
  windplume_r_snipe: 0.25,
  starspark_r_telegraph: 0.28,
  starspark_r_impact: 0.3,
  starspark_chain_detonate: 0.14,
  tidebreaker_q2_execute: 0.2,
  tidebreaker_w_burst: 0.26,
  tidebreaker_r_cleave: 0.3,
  tidebreaker_r_shatter: 0.22,
  duskbell_chime_burst: 0.2,
  duskbell_q_wave: 0.22,
  duskbell_e_silence: 0.24,
  duskbell_r_sanctuary: 0.3,
  wayweaver_q_bind: 0.22,
  wayweaver_w_banner: 4.9,
  wayweaver_e_pull: 0.24,
  wayweaver_r_array: 0.32,
  nightswallow_q_double: 0.2,
  nightswallow_w_reset: 0.2,
  nightswallow_e_veil: 0.24,
  nightswallow_r_execute: 0.3,
  altar_ally_captured: 0.5,
  altar_enemy_captured: 0.5,
  altar_skylance: 1.5,
  altar_contested: 3.5,
  enemy_channel_alert: 1.2,
  enemy_channel_interrupt: 0.3,
  boss_danger_telegraph: 0.48,
  boss_crown_shatter: 0.8,
  prep_countdown: 0.35,
  ult_ready: 0.6,
  wave_start: 0.5,
  victory: 1.0,
  defeat: 1.0,
};

const ALERT_CUE_SPECS: Readonly<Record<AlertAudioCueKind, { gain: number; priority: number }>> = {
  boss_spawned: { gain: 1.0, priority: 95 },
  beast_awakened: { gain: 0.9, priority: 88 },
  beacon_under_attack: { gain: 0.96, priority: 95 },
  tower_critical: { gain: 0.88, priority: 84 },
  hero_revived: { gain: 0.86, priority: 74 },
  item_lifeline_proc: { gain: 0.96, priority: 90 },
  item_unyielding_proc: { gain: 0.86, priority: 78 },
  ui_volume_preview: { gain: 0.72, priority: 70 },
  lane_leak: { gain: 0.9, priority: 88 },
  sanctuary_cast: { gain: 0.94, priority: 86 },
  sanctuary_deflect: { gain: 0.85, priority: 74 },
  sanctuary_clutch_save: { gain: 0.98, priority: 94 },
  sanctuary_bloom: { gain: 0.92, priority: 88 },
  ironwall_q_refund: { gain: 0.88, priority: 80 },
  ironwall_rock_wave: { gain: 0.9, priority: 78 },
  ironwall_r_cast: { gain: 0.96, priority: 90 },
  ironwall_r_tremor: { gain: 0.78, priority: 72 },
  ironwall_r_detonate: { gain: 0.98, priority: 94 },
  windplume_pierce_shot: { gain: 0.78, priority: 76 },
  windplume_r_snipe: { gain: 0.92, priority: 86 },
  starspark_r_telegraph: { gain: 0.92, priority: 88 },
  starspark_r_impact: { gain: 0.98, priority: 94 },
  starspark_chain_detonate: { gain: 0.86, priority: 82 },
  tidebreaker_q2_execute: { gain: 0.92, priority: 86 },
  tidebreaker_w_burst: { gain: 0.94, priority: 88 },
  tidebreaker_r_cleave: { gain: 0.96, priority: 92 },
  tidebreaker_r_shatter: { gain: 0.92, priority: 90 },
  duskbell_chime_burst: { gain: 0.84, priority: 78 },
  duskbell_q_wave: { gain: 0.88, priority: 82 },
  duskbell_e_silence: { gain: 0.9, priority: 86 },
  duskbell_r_sanctuary: { gain: 0.98, priority: 94 },
  wayweaver_q_bind: { gain: 0.88, priority: 82 },
  wayweaver_w_banner: { gain: 0.86, priority: 80 },
  wayweaver_e_pull: { gain: 0.88, priority: 84 },
  wayweaver_r_array: { gain: 0.98, priority: 94 },
  nightswallow_q_double: { gain: 0.86, priority: 80 },
  nightswallow_w_reset: { gain: 0.9, priority: 84 },
  nightswallow_e_veil: { gain: 0.88, priority: 84 },
  nightswallow_r_execute: { gain: 0.98, priority: 94 },
  altar_ally_captured: { gain: 0.96, priority: 92 },
  altar_enemy_captured: { gain: 0.96, priority: 92 },
  altar_skylance: { gain: 0.84, priority: 76 },
  altar_contested: { gain: 0.8, priority: 76 },
  enemy_channel_alert: { gain: 0.82, priority: 82 },
  enemy_channel_interrupt: { gain: 0.92, priority: 88 },
  boss_danger_telegraph: { gain: 0.9, priority: 88 },
  boss_crown_shatter: { gain: 0.98, priority: 94 },
  prep_countdown: { gain: 0.68, priority: 74 },
  ult_ready: { gain: 0.78, priority: 78 },
};

export function getAlertCuePriority(kind: AlertAudioCueKind): number {
  return ALERT_CUE_SPECS[kind].priority;
}

const SKILL_SLOT_TO_CUE: Readonly<Record<SkillSlot, AudioCueKind>> = {
  Q: 'skill_q',
  W: 'skill_w',
  E: 'skill_e',
  R: 'skill_r',
};

interface PlannedCandidate {
  cue: AudioCue;
  order: number;
}

type SimEventCueKind =
  | 'player_hit'
  | 'unit_hit'
  | 'skill_q'
  | 'skill_w'
  | 'skill_e'
  | 'skill_r'
  | 'last_hit'
  | 'kill'
  | 'boss_slain'
  | 'hero_downed'
  | 'level_up'
  | 'tower_destroyed'
  | 'tower_rebuild_started'
  | 'tower_rebuilt'
  | 'wave_start'
  | 'victory'
  | 'defeat'
  | 'beast_slain'
  | 'tower_repaired'
  | 'tower_upgraded'
  | 'item_crafted'
  | 'item_bought'
  | 'item_sold'
  | 'doctrine_selected';

interface CandidateSlot {
  cue: AudioCue;
  order: number;
  active: boolean;
}

function makeCandidateSlot(kind: SimEventCueKind): CandidateSlot {
  return {
    cue: { kind, gain: 0, priority: 0, pitch: 1, tick: 0 },
    order: 0,
    active: false,
  };
}

function createCandidateSlotPool(): Record<SimEventCueKind, CandidateSlot> {
  return {
    player_hit: makeCandidateSlot('player_hit'),
    unit_hit: makeCandidateSlot('unit_hit'),
    skill_q: makeCandidateSlot('skill_q'),
    skill_w: makeCandidateSlot('skill_w'),
    skill_e: makeCandidateSlot('skill_e'),
    skill_r: makeCandidateSlot('skill_r'),
    last_hit: makeCandidateSlot('last_hit'),
    kill: makeCandidateSlot('kill'),
    boss_slain: makeCandidateSlot('boss_slain'),
    hero_downed: makeCandidateSlot('hero_downed'),
    level_up: makeCandidateSlot('level_up'),
    tower_destroyed: makeCandidateSlot('tower_destroyed'),
    tower_rebuild_started: makeCandidateSlot('tower_rebuild_started'),
    tower_rebuilt: makeCandidateSlot('tower_rebuilt'),
    wave_start: makeCandidateSlot('wave_start'),
    victory: makeCandidateSlot('victory'),
    defeat: makeCandidateSlot('defeat'),
    beast_slain: makeCandidateSlot('beast_slain'),
    tower_repaired: makeCandidateSlot('tower_repaired'),
    tower_upgraded: makeCandidateSlot('tower_upgraded'),
    item_crafted: makeCandidateSlot('item_crafted'),
    item_bought: makeCandidateSlot('item_bought'),
    item_sold: makeCandidateSlot('item_sold'),
    doctrine_selected: makeCandidateSlot('doctrine_selected'),
  };
}

function compareCandidateSlots(a: CandidateSlot, b: CandidateSlot): number {
  if (b.cue.priority !== a.cue.priority) {
    return b.cue.priority - a.cue.priority;
  }
  if (b.cue.gain !== a.cue.gain) {
    return b.cue.gain - a.cue.gain;
  }
  return a.order - b.order;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function deterministicPitch(seedA: number, seedB: number, spread = 0.05): number {
  const hash = Math.abs(((seedA * 73856093) ^ (seedB * 19349663)) | 0) % 101;
  const normalized = (hash / 50) - 1; // [-1, 1]
  return 1 + normalized * spread;
}

function mapEventToCue(event: SimEvent, playerHeroId: EntityId): AudioCue | null {
  switch (event.type) {
    case 'damage': {
      const amount = Number.isFinite(event.amount) ? event.amount : 0;
      const blocked = Number.isFinite(event.blocked) ? event.blocked : 0;
      if (amount <= 0 && blocked <= 0) {
        return null;
      }
      const effectiveImpact = Math.max(0, amount) + Math.max(0, blocked) * 0.5;
      const scale = clamp(0.55 + Math.log10(1 + effectiveImpact) * 0.22, 0.55, 1.0);
      const isPlayerSource = event.sourceId === playerHeroId;
      const isPlayerTarget = event.targetId === playerHeroId;

      if (isPlayerSource || isPlayerTarget) {
        return {
          kind: 'player_hit',
          gain: clamp(isPlayerSource ? scale : scale * 0.9, 0.4, 1.0),
          priority: isPlayerSource ? 52 : 50,
          pitch: deterministicPitch(event.tick, event.targetId, 0.06),
          tick: event.tick,
        };
      }

      return {
        kind: 'unit_hit',
        gain: clamp(scale * 0.48, 0.2, 0.55),
        priority: 20,
        pitch: deterministicPitch(event.tick, event.targetId + event.sourceId, 0.08),
        tick: event.tick,
      };
    }

    case 'skill_cast': {
      const kind = SKILL_SLOT_TO_CUE[event.slot];
      if (!kind) {
        return null;
      }
      const isPlayer = event.heroId === playerHeroId;
      const isUltimate = event.slot === 'R';
      return {
        kind,
        gain: isPlayer ? 1.0 : isUltimate ? 0.58 : 0.42,
        priority: isPlayer ? (isUltimate ? 75 : 65) : isUltimate ? 55 : 45,
        pitch: deterministicPitch(event.tick, event.heroId, 0.03),
        tick: event.tick,
      };
    }

    case 'kill': {
      if (event.victimKind === 'boss') {
        return {
          kind: 'boss_slain',
          gain: 1.0,
          priority: 94,
          pitch: 1.0,
          tick: event.tick,
        };
      }
      if (event.isLastHitByPlayer) {
        return {
          kind: 'last_hit',
          gain: 0.95,
          priority: 70,
          pitch: deterministicPitch(event.tick, event.victimId, 0.035),
          tick: event.tick,
        };
      }
      if (event.victimKind === 'tower' || event.victimKind === 'beacon') {
        // Tower collapse is voiced by tower_destroyed; beacon collapse is voiced by game_over.
        return null;
      }
      if (event.victimKind === 'hero') {
        const isPlayerVictim = event.victimId === playerHeroId;
        return {
          kind: 'hero_downed',
          gain: isPlayerVictim ? 0.96 : 0.82,
          priority: isPlayerVictim ? 84 : 76,
          pitch: 1.0,
          tick: event.tick,
        };
      }
      return {
        kind: 'kill',
        gain: 0.45,
        priority: 40,
        pitch: deterministicPitch(event.tick, event.victimId, 0.07),
        tick: event.tick,
      };
    }

    case 'level_up': {
      if (event.heroId !== playerHeroId) {
        return null;
      }
      return {
        kind: 'level_up',
        gain: 1.0,
        priority: 80,
        pitch: 1.0,
        tick: event.tick,
      };
    }

    case 'tower_destroyed': {
      return {
        kind: 'tower_destroyed',
        gain: 1.0,
        priority: 90,
        pitch: 1.0,
        tick: event.tick,
      };
    }

    case 'tower_rebuild_started': {
      return {
        kind: 'tower_rebuild_started',
        gain: 0.9,
        priority: 76,
        pitch: 1.0,
        tick: event.tick,
      };
    }

    case 'tower_rebuilt': {
      return {
        kind: 'tower_rebuilt',
        gain: 1.0,
        priority: 88,
        pitch: 1.0,
        tick: event.tick,
      };
    }

    case 'phase_change': {
      if (event.phase !== 'wave') {
        return null;
      }
      return {
        kind: 'wave_start',
        gain: 1.0,
        priority: 85,
        pitch: 1.0,
        tick: event.tick,
      };
    }

    case 'game_over': {
      return {
        kind: event.result === 'victory' ? 'victory' : 'defeat',
        gain: 1.0,
        priority: 100,
        pitch: 1.0,
        tick: event.tick,
      };
    }

    case 'beast_slain': {
      return {
        kind: 'beast_slain',
        gain: 1.0,
        priority: 92,
        pitch: 1.0,
        tick: event.tick,
      };
    }

    case 'gold_change': {
      if (event.delta < 0 && event.reason === 'repair_tower') {
        return {
          kind: 'tower_repaired',
          gain: 0.85,
          priority: 72,
          pitch: 1.0,
          tick: event.tick,
        };
      }
      if (event.delta < 0 && event.reason === 'upgrade_tower') {
        return {
          kind: 'tower_upgraded',
          gain: 0.95,
          priority: 82,
          pitch: 1.0,
          tick: event.tick,
        };
      }
      if (event.delta < 0 && event.reason.startsWith('buy_item:')) {
        const itemId = event.reason.slice('buy_item:'.length);
        const isFinishedCraft = getItemDefinition(itemId)?.tier === 2;
        return {
          kind: isFinishedCraft ? 'item_crafted' : 'item_bought',
          gain: isFinishedCraft ? 0.94 : 0.82,
          priority: isFinishedCraft ? 84 : 74,
          pitch: 1.0,
          tick: event.tick,
        };
      }
      if (event.delta > 0 && event.reason.startsWith('sell_item:')) {
        return {
          kind: 'item_sold',
          gain: 0.8,
          priority: 72,
          pitch: 1.0,
          tick: event.tick,
        };
      }
      if (event.delta > 0 && event.reason === 'doctrine_rebate') {
        return {
          kind: 'last_hit',
          gain: 0.86,
          priority: 74,
          pitch: 1.12,
          tick: event.tick,
        };
      }
      if (event.delta > 0 && event.reason === 'doctrine_salvage') {
        return {
          kind: 'last_hit',
          gain: 0.78,
          priority: 68,
          pitch: 1.04,
          tick: event.tick,
        };
      }
      return null;
    }

    case 'doctrine_selected': {
      return {
        kind: 'doctrine_selected',
        gain: 0.94,
        priority: 90,
        pitch: 1.0,
        tick: event.tick,
      };
    }

    case 'heal':
    case 'status_applied':
      return null;
  }
}

function rankAudioCues(
  events: readonly SimEvent[],
  playerHeroId: EntityId,
): AudioCue[] {
  if (events.length === 0) {
    return [];
  }

  const bestByKind = new Map<AudioCueKind, PlannedCandidate>();

  for (let i = 0; i < events.length; i++) {
    const event = events[i];
    if (!event) {
      continue;
    }
    const cue = mapEventToCue(event, playerHeroId);
    if (cue === null) {
      continue;
    }

    const existing = bestByKind.get(cue.kind);
    if (
      existing === undefined ||
      cue.priority > existing.cue.priority ||
      (cue.priority === existing.cue.priority && cue.gain > existing.cue.gain)
    ) {
      bestByKind.set(cue.kind, { cue, order: existing?.order ?? i });
    }
  }

  if (bestByKind.size === 0) {
    return [];
  }

  const ranked = Array.from(bestByKind.values()).sort((a, b) => {
    if (b.cue.priority !== a.cue.priority) {
      return b.cue.priority - a.cue.priority;
    }
    if (b.cue.gain !== a.cue.gain) {
      return b.cue.gain - a.cue.gain;
    }
    return a.order - b.order;
  });

  const result: AudioCue[] = new Array(ranked.length);
  for (let i = 0; i < ranked.length; i++) {
    result[i] = ranked[i].cue;
  }
  return result;
}

/**
 * Pure planner translating a frame's simulation events into a bounded, prioritized list
 * of audio cues. Deduplicates per cue kind so mass combat cannot clip or flood voices.
 */
export function planAudioCues(
  events: readonly SimEvent[],
  playerHeroId: EntityId,
): AudioCue[] {
  const ranked = rankAudioCues(events, playerHeroId);
  return ranked.length > MAX_CUES_PER_FRAME
    ? ranked.slice(0, MAX_CUES_PER_FRAME)
    : ranked;
}

function defaultCreateAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const win = window as unknown as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  const AudioCtx = win.AudioContext ?? win.webkitAudioContext;
  if (typeof AudioCtx !== 'function') {
    return null;
  }
  try {
    return new AudioCtx();
  } catch {
    return null;
  }
}

function createNoiseBuffer(ctx: AudioContext): AudioBuffer | null {
  try {
    const sampleRate = Math.max(8000, Math.floor(ctx.sampleRate || 44100));
    const length = sampleRate; // 1 second of reusable white noise
    const buffer = ctx.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);
    // Deterministic LCG so noise generation stays lightweight and repeatable.
    let state = 0x51f15e51;
    for (let i = 0; i < length; i++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      data[i] = (state / 0x80000000) - 1;
    }
    return buffer;
  } catch {
    return null;
  }
}

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterInput: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private masterGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  private readonly masterVolume: number;
  private readonly createAudioContextFn: () => AudioContext | null;
  private readonly persistStorage: AudioStorageLike | null;

  private volumePct = 100;
  private muted = false;
  private disposed = false;
  private noiseOffsetCursor = 0;
  private readonly lastPlayedAt = new Map<AudioCueKind, number>();
  private readonly activeVoiceEnds: number[] = [];
  private readonly candidateSlots: Record<SimEventCueKind, CandidateSlot> =
    createCandidateSlotPool();
  private readonly activeCandidatesScratch: CandidateSlot[] = [];
  private readonly alertCueScratch: AudioCue = {
    kind: 'ui_volume_preview',
    gain: 0,
    priority: 0,
    pitch: 1,
    tick: 0,
  };

  constructor(options?: SoundEngineOptions) {
    const rawMasterVolume = options?.masterVolume;
    this.masterVolume =
      rawMasterVolume !== undefined && Number.isFinite(rawMasterVolume)
        ? clamp(rawMasterVolume, 0, 1)
        : DEFAULT_MASTER_VOLUME;
    this.createAudioContextFn =
      options?.createAudioContext ?? defaultCreateAudioContext;
    this.persistStorage = options?.persist
      ? (options.storage !== undefined ? options.storage : getDefaultAudioStorage())
      : null;
    if (this.persistStorage) {
      const saved = loadAudioPrefs(this.persistStorage);
      this.volumePct = saved.volumePct;
      this.muted = saved.muted;
    }
  }

  unlock(): void {
    if (this.disposed) {
      return;
    }
    if (!this.ctx) {
      this.initializeContext();
    }
    if (!this.ctx || this.ctx.state === 'closed') {
      return;
    }
    if (this.ctx.state !== 'running') {
      try {
        const res = this.ctx.resume();
        if (res && typeof res.catch === 'function') {
          res.catch(() => {});
        }
      } catch {
        // Ignore autoplay or environment errors gracefully.
      }
    }
  }

  private getEffectiveGain(): number {
    return this.muted ? 0 : this.masterVolume * (this.volumePct / 100);
  }

  private applyMasterGain(target: number): void {
    if (this.disposed || !this.ctx || !this.masterGain || this.ctx.state === 'closed') {
      return;
    }
    const gainParam = this.masterGain.gain;
    const now =
      Number.isFinite(this.ctx.currentTime) && this.ctx.currentTime >= 0
        ? this.ctx.currentTime
        : 0;

    if (this.ctx.state !== 'running') {
      try {
        gainParam.cancelScheduledValues(0);
        gainParam.setValueAtTime(target, now);
      } catch {
        // Fall through to intrinsic value update.
      }
      gainParam.value = target;
      return;
    }

    try {
      const paramWithHold = gainParam as AudioParam & {
        cancelAndHoldAtTime?: (cancelTime: number) => AudioParam;
      };
      if (typeof paramWithHold.cancelAndHoldAtTime === 'function') {
        paramWithHold.cancelAndHoldAtTime(now);
      } else {
        const currentVal = Number.isFinite(gainParam.value)
          ? clamp(gainParam.value, 0, 1)
          : target;
        gainParam.cancelScheduledValues(now);
        gainParam.setValueAtTime(currentVal, now);
      }
      gainParam.linearRampToValueAtTime(target, now + 0.02);
    } catch {
      gainParam.value = target;
    }
  }

  setMuted(muted: boolean): void {
    if (this.disposed) {
      return;
    }
    const nextMuted = Boolean(muted);
    if (nextMuted === this.muted) {
      return;
    }
    this.muted = nextMuted;
    if (this.persistStorage) {
      saveAudioPrefs({ volumePct: this.volumePct, muted: this.muted }, this.persistStorage);
    }
    this.applyMasterGain(this.getEffectiveGain());
  }

  isMuted(): boolean {
    return this.muted;
  }

  getVolumePct(): number {
    return this.volumePct;
  }

  setVolumePct(volumePct: number): void {
    if (this.disposed || !Number.isFinite(volumePct)) {
      return;
    }
    const nextPct = Math.round(clamp(volumePct, 0, 100));
    if (nextPct === this.volumePct) {
      return;
    }
    this.volumePct = nextPct;
    if (this.persistStorage) {
      saveAudioPrefs({ volumePct: this.volumePct, muted: this.muted }, this.persistStorage);
    }
    this.applyMasterGain(this.getEffectiveGain());
  }

  private isCueOnCooldown(kind: AudioCueKind, now: number): boolean {
    const lastTime = this.lastPlayedAt.get(kind);
    if (lastTime === undefined) {
      return false;
    }
    return now >= lastTime && now - lastTime < CUE_COOLDOWN_SECONDS[kind];
  }

  private resetCandidateScratch(): void {
    const active = this.activeCandidatesScratch;
    for (let i = 0; i < active.length; i++) {
      active[i].active = false;
    }
    active.length = 0;
  }

  private recordCandidate(
    kind: SimEventCueKind,
    gain: number,
    priority: number,
    pitch: number,
    tick: number,
    order: number,
  ): void {
    const slot = this.candidateSlots[kind];
    if (!slot.active) {
      slot.active = true;
      slot.order = order;
      slot.cue.gain = gain;
      slot.cue.priority = priority;
      slot.cue.pitch = pitch;
      slot.cue.tick = tick;
      this.activeCandidatesScratch.push(slot);
      return;
    }
    if (
      priority > slot.cue.priority ||
      (priority === slot.cue.priority && gain > slot.cue.gain)
    ) {
      slot.cue.gain = gain;
      slot.cue.priority = priority;
      slot.cue.pitch = pitch;
      slot.cue.tick = tick;
    }
  }

  private collectEligibleCandidates(
    events: readonly SimEvent[],
    playerHeroId: EntityId,
    now: number,
  ): void {
    for (let i = 0; i < events.length; i++) {
      const event = events[i];
      if (!event) {
        continue;
      }

      switch (event.type) {
        case 'damage': {
          const amount = Number.isFinite(event.amount) ? event.amount : 0;
          const blocked = Number.isFinite(event.blocked) ? event.blocked : 0;
          if (amount <= 0 && blocked <= 0) {
            break;
          }
          const isPlayerSource = event.sourceId === playerHeroId;
          const isPlayerTarget = event.targetId === playerHeroId;

          if (isPlayerSource || isPlayerTarget) {
            if (this.isCueOnCooldown('player_hit', now)) {
              break;
            }
            const slot = this.candidateSlots.player_hit;
            const priority = isPlayerSource ? 52 : 50;
            const maxGain = isPlayerSource ? 1.0 : 0.9;
            if (
              slot.active &&
              (priority < slot.cue.priority ||
                (priority === slot.cue.priority && slot.cue.gain >= maxGain))
            ) {
              break;
            }
            const effectiveImpact = Math.max(0, amount) + Math.max(0, blocked) * 0.5;
            const scale = clamp(0.55 + Math.log10(1 + effectiveImpact) * 0.22, 0.55, 1.0);
            const gain = clamp(isPlayerSource ? scale : scale * 0.9, 0.4, 1.0);
            if (!slot.active || priority > slot.cue.priority || gain > slot.cue.gain) {
              this.recordCandidate(
                'player_hit',
                gain,
                priority,
                deterministicPitch(event.tick, event.targetId, 0.06),
                event.tick,
                i,
              );
            }
            break;
          }

          if (this.isCueOnCooldown('unit_hit', now)) {
            break;
          }
          const slot = this.candidateSlots.unit_hit;
          if (slot.active && slot.cue.gain >= 0.48) {
            break;
          }
          const effectiveImpact = Math.max(0, amount) + Math.max(0, blocked) * 0.5;
          const scale = clamp(0.55 + Math.log10(1 + effectiveImpact) * 0.22, 0.55, 1.0);
          const gain = clamp(scale * 0.48, 0.2, 0.55);
          if (!slot.active || 20 > slot.cue.priority || gain > slot.cue.gain) {
            this.recordCandidate(
              'unit_hit',
              gain,
              20,
              deterministicPitch(event.tick, event.targetId + event.sourceId, 0.08),
              event.tick,
              i,
            );
          }
          break;
        }

        case 'skill_cast': {
          const kind: SimEventCueKind | null =
            event.slot === 'Q'
              ? 'skill_q'
              : event.slot === 'W'
                ? 'skill_w'
                : event.slot === 'E'
                  ? 'skill_e'
                  : event.slot === 'R'
                    ? 'skill_r'
                    : null;
          if (kind === null || this.isCueOnCooldown(kind, now)) {
            break;
          }
          const isPlayer = event.heroId === playerHeroId;
          const isUltimate = event.slot === 'R';
          const gain = isPlayer ? 1.0 : isUltimate ? 0.58 : 0.42;
          const priority = isPlayer ? (isUltimate ? 75 : 65) : isUltimate ? 55 : 45;
          const slot = this.candidateSlots[kind];
          if (
            slot.active &&
            (priority < slot.cue.priority ||
              (priority === slot.cue.priority && gain <= slot.cue.gain))
          ) {
            break;
          }
          this.recordCandidate(
            kind,
            gain,
            priority,
            deterministicPitch(event.tick, event.heroId, 0.03),
            event.tick,
            i,
          );
          break;
        }

        case 'kill': {
          if (event.victimKind === 'boss') {
            if (!this.isCueOnCooldown('boss_slain', now)) {
              this.recordCandidate('boss_slain', 1.0, 94, 1.0, event.tick, i);
            }
            break;
          }
          if (event.isLastHitByPlayer) {
            if (this.isCueOnCooldown('last_hit', now)) {
              break;
            }
            const slot = this.candidateSlots.last_hit;
            if (
              slot.active &&
              (70 < slot.cue.priority || (70 === slot.cue.priority && 0.95 <= slot.cue.gain))
            ) {
              break;
            }
            this.recordCandidate(
              'last_hit',
              0.95,
              70,
              deterministicPitch(event.tick, event.victimId, 0.035),
              event.tick,
              i,
            );
            break;
          }
          if (event.victimKind === 'tower' || event.victimKind === 'beacon') {
            // Tower collapse is voiced by tower_destroyed; beacon collapse is voiced by game_over.
            break;
          }
          if (event.victimKind === 'hero') {
            if (this.isCueOnCooldown('hero_downed', now)) {
              break;
            }
            const isPlayerVictim = event.victimId === playerHeroId;
            this.recordCandidate(
              'hero_downed',
              isPlayerVictim ? 0.96 : 0.82,
              isPlayerVictim ? 84 : 76,
              1.0,
              event.tick,
              i,
            );
            break;
          }
          if (this.isCueOnCooldown('kill', now)) {
            break;
          }
          const slot = this.candidateSlots.kill;
          if (
            slot.active &&
            (40 < slot.cue.priority || (40 === slot.cue.priority && 0.45 <= slot.cue.gain))
          ) {
            break;
          }
          this.recordCandidate(
            'kill',
            0.45,
            40,
            deterministicPitch(event.tick, event.victimId, 0.07),
            event.tick,
            i,
          );
          break;
        }

        case 'level_up': {
          if (event.heroId !== playerHeroId || this.isCueOnCooldown('level_up', now)) {
            break;
          }
          this.recordCandidate('level_up', 1.0, 80, 1.0, event.tick, i);
          break;
        }

        case 'tower_destroyed': {
          if (!this.isCueOnCooldown('tower_destroyed', now)) {
            this.recordCandidate('tower_destroyed', 1.0, 90, 1.0, event.tick, i);
          }
          break;
        }

        case 'tower_rebuild_started': {
          if (!this.isCueOnCooldown('tower_rebuild_started', now)) {
            this.recordCandidate('tower_rebuild_started', 0.9, 76, 1.0, event.tick, i);
          }
          break;
        }

        case 'tower_rebuilt': {
          if (!this.isCueOnCooldown('tower_rebuilt', now)) {
            this.recordCandidate('tower_rebuilt', 1.0, 88, 1.0, event.tick, i);
          }
          break;
        }

        case 'phase_change': {
          if (event.phase === 'wave' && !this.isCueOnCooldown('wave_start', now)) {
            this.recordCandidate('wave_start', 1.0, 85, 1.0, event.tick, i);
          }
          break;
        }

        case 'game_over': {
          const kind: SimEventCueKind = event.result === 'victory' ? 'victory' : 'defeat';
          if (!this.isCueOnCooldown(kind, now)) {
            this.recordCandidate(kind, 1.0, 100, 1.0, event.tick, i);
          }
          break;
        }

        case 'beast_slain': {
          if (!this.isCueOnCooldown('beast_slain', now)) {
            this.recordCandidate('beast_slain', 1.0, 92, 1.0, event.tick, i);
          }
          break;
        }

        case 'gold_change': {
          if (event.delta < 0 && event.reason === 'repair_tower') {
            if (!this.isCueOnCooldown('tower_repaired', now)) {
              this.recordCandidate('tower_repaired', 0.85, 72, 1.0, event.tick, i);
            }
            break;
          }
          if (event.delta < 0 && event.reason === 'upgrade_tower') {
            if (!this.isCueOnCooldown('tower_upgraded', now)) {
              this.recordCandidate('tower_upgraded', 0.95, 82, 1.0, event.tick, i);
            }
            break;
          }
          if (event.delta < 0 && event.reason.startsWith('buy_item:')) {
            const itemId = event.reason.slice('buy_item:'.length);
            const isFinishedCraft = getItemDefinition(itemId)?.tier === 2;
            const kind: SimEventCueKind = isFinishedCraft ? 'item_crafted' : 'item_bought';
            if (!this.isCueOnCooldown(kind, now)) {
              this.recordCandidate(
                kind,
                isFinishedCraft ? 0.94 : 0.82,
                isFinishedCraft ? 84 : 74,
                1.0,
                event.tick,
                i,
              );
            }
            break;
          }
          if (event.delta > 0 && event.reason.startsWith('sell_item:')) {
            if (!this.isCueOnCooldown('item_sold', now)) {
              this.recordCandidate('item_sold', 0.8, 72, 1.0, event.tick, i);
            }
            break;
          }
          if (event.delta > 0 && event.reason === 'doctrine_rebate') {
            if (!this.isCueOnCooldown('last_hit', now)) {
              this.recordCandidate('last_hit', 0.86, 74, 1.12, event.tick, i);
            }
            break;
          }
          if (event.delta > 0 && event.reason === 'doctrine_salvage') {
            if (!this.isCueOnCooldown('last_hit', now)) {
              this.recordCandidate('last_hit', 0.78, 68, 1.04, event.tick, i);
            }
            break;
          }
          break;
        }

        case 'doctrine_selected': {
          if (!this.isCueOnCooldown('doctrine_selected', now)) {
            this.recordCandidate('doctrine_selected', 0.94, 90, 1.0, event.tick, i);
          }
          break;
        }

        case 'heal':
        case 'status_applied':
          break;
      }
    }
  }

  processEvents(events: readonly SimEvent[], playerHeroId: EntityId): void {
    if (this.disposed || this.muted || this.volumePct <= 0 || events.length === 0) {
      return;
    }
    if (!this.ctx || !this.masterInput || this.ctx.state !== 'running') {
      return;
    }

    const now = this.ctx.currentTime;
    if (!Number.isFinite(now) || now < 0) {
      return;
    }

    // Collect and rank only off-cooldown distinct cue kinds using pre-allocated scratch
    // slots (zero per-frame heap churn), so on-cooldown cues never starve eligible
    // lower-priority cues while still capping played cues per frame.
    const active = this.activeCandidatesScratch;
    this.resetCandidateScratch();

    try {
      this.collectEligibleCandidates(events, playerHeroId, now);
      if (active.length === 0) {
        return;
      }

      if (active.length > 1) {
        active.sort(compareCandidateSlots);
      }

      this.pruneEndedVoices(now);

      let playedThisFrame = 0;
      for (let i = 0; i < active.length; i++) {
        if (playedThisFrame >= MAX_CUES_PER_FRAME) {
          break;
        }

        const cue = active[i].cue;
        if (cue.priority < CRITICAL_PRIORITY_THRESHOLD) {
          const cap =
            cue.priority >= HIGH_PRIORITY_THRESHOLD ? HARD_VOICE_CAP : SOFT_VOICE_CAP;
          if (this.activeVoiceEnds.length >= cap) {
            continue;
          }
        }

        const duration = this.synthesizeCue(cue, now);
        if (duration > 0) {
          this.lastPlayedAt.set(cue.kind, now);
          this.activeVoiceEnds.push(now + duration);
          playedThisFrame++;
        }
      }
    } finally {
      this.resetCandidateScratch();
    }
  }

  /**
   * Triggers a rate-limited tactical alert or sanctuary cue (e.g. lane breach warning
   * or Lanternkeeper 3-beat "不灭长明" climax) while honoring mute state, per-kind
   * cooldown, and hard voice caps.
   */
  triggerAlertCue(kind: AlertAudioCueKind, tick = 0, pitch = 1.0): boolean {
    if (
      this.disposed ||
      this.muted ||
      this.volumePct <= 0 ||
      !this.ctx ||
      !this.masterInput ||
      this.ctx.state !== 'running'
    ) {
      return false;
    }
    const now = this.ctx.currentTime;
    if (!Number.isFinite(now) || now < 0) {
      return false;
    }
    this.pruneEndedVoices(now);

    if (this.isCueOnCooldown(kind, now)) {
      return false;
    }
    if (this.activeVoiceEnds.length >= HARD_VOICE_CAP) {
      return false;
    }

    const spec = ALERT_CUE_SPECS[kind];
    const cleanPitch = Number.isFinite(pitch) && pitch > 0 ? clamp(pitch, 0.5, 2.0) : 1.0;
    const cue = this.alertCueScratch;
    cue.kind = kind;
    cue.gain = spec.gain;
    cue.priority = spec.priority;
    cue.pitch = cleanPitch;
    cue.tick = tick;
    const duration = this.synthesizeCue(cue, now);
    if (duration > 0) {
      this.lastPlayedAt.set(kind, now);
      this.activeVoiceEnds.push(now + duration);
      return true;
    }
    return false;
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.lastPlayedAt.clear();
    this.activeVoiceEnds.length = 0;
    this.resetCandidateScratch();
    this.noiseBuffer = null;

    try {
      this.masterInput?.disconnect();
    } catch {
      // Ignore disconnect errors on teardown.
    }
    try {
      this.compressor?.disconnect();
    } catch {
      // Ignore disconnect errors on teardown.
    }
    try {
      this.masterGain?.disconnect();
    } catch {
      // Ignore disconnect errors on teardown.
    }

    const ctx = this.ctx;
    this.masterInput = null;
    this.compressor = null;
    this.masterGain = null;
    this.ctx = null;

    if (ctx && ctx.state !== 'closed') {
      try {
        const res = ctx.close();
        if (res && typeof res.catch === 'function') {
          res.catch(() => {});
        }
      } catch {
        // Ignore close errors.
      }
    }
  }

  private initializeContext(): void {
    let ctx: AudioContext | null = null;
    try {
      ctx = this.createAudioContextFn();
      if (!ctx) {
        return;
      }
      const masterInput = ctx.createGain();
      masterInput.gain.value = 1.0;

      const masterGain = ctx.createGain();
      masterGain.gain.value = this.getEffectiveGain();

      let compressor: DynamicsCompressorNode | null = null;
      if (typeof ctx.createDynamicsCompressor === 'function') {
        try {
          compressor = ctx.createDynamicsCompressor();
          compressor.threshold.value = -14;
          compressor.knee.value = 12;
          compressor.ratio.value = 6;
          compressor.attack.value = 0.005;
          compressor.release.value = 0.15;

          masterInput.connect(compressor);
          compressor.connect(masterGain);
        } catch {
          try {
            masterInput.disconnect();
          } catch {
            // Ignore partial disconnect error.
          }
          try {
            compressor?.disconnect();
          } catch {
            // Ignore partial disconnect error.
          }
          compressor = null;
          masterInput.connect(masterGain);
        }
      } else {
        masterInput.connect(masterGain);
      }

      masterGain.connect(ctx.destination);

      this.ctx = ctx;
      this.masterInput = masterInput;
      this.compressor = compressor;
      this.masterGain = masterGain;
      this.noiseBuffer = createNoiseBuffer(ctx);
    } catch {
      this.ctx = null;
      this.masterInput = null;
      this.compressor = null;
      this.masterGain = null;
      this.noiseBuffer = null;
      if (ctx && ctx.state !== 'closed') {
        try {
          const res = ctx.close();
          if (res && typeof res.catch === 'function') {
            res.catch(() => {});
          }
        } catch {
          // Ignore teardown error after partial init failure.
        }
      }
    }
  }

  private pruneEndedVoices(now: number): void {
    let write = 0;
    for (let read = 0; read < this.activeVoiceEnds.length; read++) {
      if (this.activeVoiceEnds[read] > now) {
        this.activeVoiceEnds[write++] = this.activeVoiceEnds[read];
      }
    }
    this.activeVoiceEnds.length = write;
  }

  private synthesizeCue(cue: AudioCue, t0: number): number {
    const ctx = this.ctx;
    const bus = this.masterInput;
    if (!ctx || !bus) {
      return 0;
    }

    const gain = clamp(cue.gain, 0.05, 1.0);
    const pitch = clamp(cue.pitch, 0.5, 2.0);

    try {
      switch (cue.kind) {
        case 'player_hit':
          return this.playPlayerHit(ctx, bus, t0, gain, pitch);
        case 'unit_hit':
          return this.playUnitHit(ctx, bus, t0, gain, pitch);
        case 'skill_q':
          return this.playSkillQ(ctx, bus, t0, gain, pitch);
        case 'skill_w':
          return this.playSkillW(ctx, bus, t0, gain, pitch);
        case 'skill_e':
          return this.playSkillE(ctx, bus, t0, gain, pitch);
        case 'skill_r':
          return this.playSkillR(ctx, bus, t0, gain, pitch);
        case 'last_hit':
          return this.playLastHit(ctx, bus, t0, gain, pitch);
        case 'kill':
          return this.playKill(ctx, bus, t0, gain, pitch);
        case 'level_up':
          return this.playLevelUp(ctx, bus, t0, gain);
        case 'tower_destroyed':
          return this.playTowerDestroyed(ctx, bus, t0, gain);
        case 'tower_critical':
          return this.playTowerCritical(ctx, bus, t0, gain);
        case 'tower_repaired':
          return this.playTowerRepaired(ctx, bus, t0, gain);
        case 'tower_upgraded':
          return this.playTowerUpgraded(ctx, bus, t0, gain);
        case 'tower_rebuild_started':
          return this.playTowerRebuildStarted(ctx, bus, t0, gain);
        case 'tower_rebuilt':
          return this.playTowerRebuilt(ctx, bus, t0, gain);
        case 'item_bought':
          return this.playItemBought(ctx, bus, t0, gain);
        case 'item_crafted':
          return this.playItemCrafted(ctx, bus, t0, gain);
        case 'item_sold':
          return this.playItemSold(ctx, bus, t0, gain);
        case 'doctrine_selected':
          return this.playDoctrineSelected(ctx, bus, t0, gain);
        case 'boss_spawned':
          return this.playBossSpawned(ctx, bus, t0, gain);
        case 'boss_slain':
          return this.playBossSlain(ctx, bus, t0, gain);
        case 'beast_awakened':
          return this.playBeastAwakened(ctx, bus, t0, gain);
        case 'beast_slain':
          return this.playBeastSlain(ctx, bus, t0, gain);
        case 'beacon_under_attack':
          return this.playBeaconUnderAttack(ctx, bus, t0, gain);
        case 'hero_downed':
          return this.playHeroDowned(ctx, bus, t0, gain);
        case 'hero_revived':
          return this.playHeroRevived(ctx, bus, t0, gain);
        case 'item_lifeline_proc':
          return this.playItemLifelineProc(ctx, bus, t0, gain);
        case 'item_unyielding_proc':
          return this.playItemUnyieldingProc(ctx, bus, t0, gain);
        case 'ui_volume_preview':
          return this.playUiVolumePreview(ctx, bus, t0, gain);
        case 'lane_leak':
          return this.playLaneLeak(ctx, bus, t0, gain);
        case 'sanctuary_cast':
          return this.playSanctuaryCast(ctx, bus, t0, gain);
        case 'sanctuary_deflect':
          return this.playSanctuaryDeflect(ctx, bus, t0, gain);
        case 'sanctuary_clutch_save':
          return this.playSanctuaryClutchSave(ctx, bus, t0, gain);
        case 'sanctuary_bloom':
          return this.playSanctuaryBloom(ctx, bus, t0, gain);
        case 'ironwall_q_refund':
          return this.playIronwallQRefund(ctx, bus, t0, gain);
        case 'ironwall_rock_wave':
          return this.playIronwallRockWave(ctx, bus, t0, gain);
        case 'ironwall_r_cast':
          return this.playIronwallRCast(ctx, bus, t0, gain);
        case 'ironwall_r_tremor':
          return this.playIronwallRTremor(ctx, bus, t0, gain);
        case 'ironwall_r_detonate':
          return this.playIronwallRDetonate(ctx, bus, t0, gain);
        case 'windplume_pierce_shot':
          return this.playWindplumePierceShot(ctx, bus, t0, gain);
        case 'windplume_r_snipe':
          return this.playWindplumeRSnipe(ctx, bus, t0, gain);
        case 'starspark_r_telegraph':
          return this.playStarsparkRTelegraph(ctx, bus, t0, gain);
        case 'starspark_r_impact':
          return this.playStarsparkRImpact(ctx, bus, t0, gain);
        case 'starspark_chain_detonate':
          return this.playStarsparkChainDetonate(ctx, bus, t0, gain);
        case 'tidebreaker_q2_execute':
          return this.playTidebreakerQ2Execute(ctx, bus, t0, gain);
        case 'tidebreaker_w_burst':
          return this.playTidebreakerWBurst(ctx, bus, t0, gain);
        case 'tidebreaker_r_cleave':
          return this.playTidebreakerRCleave(ctx, bus, t0, gain);
        case 'tidebreaker_r_shatter':
          return this.playTidebreakerRShatter(ctx, bus, t0, gain);
        case 'duskbell_chime_burst':
          return this.playDuskbellChimeBurst(ctx, bus, t0, gain);
        case 'duskbell_q_wave':
          return this.playDuskbellQWave(ctx, bus, t0, gain);
        case 'duskbell_e_silence':
          return this.playDuskbellESilence(ctx, bus, t0, gain);
        case 'duskbell_r_sanctuary':
          return this.playDuskbellRSanctuary(ctx, bus, t0, gain);
        case 'wayweaver_q_bind':
          return this.playWayweaverQBind(ctx, bus, t0, gain);
        case 'wayweaver_w_banner':
          return this.playWayweaverWBanner(ctx, bus, t0, gain);
        case 'wayweaver_e_pull':
          return this.playWayweaverEPull(ctx, bus, t0, gain);
        case 'wayweaver_r_array':
          return this.playWayweaverRArray(ctx, bus, t0, gain);
        case 'nightswallow_q_double':
          return this.playNightswallowQDouble(ctx, bus, t0, gain);
        case 'nightswallow_w_reset':
          return this.playNightswallowWReset(ctx, bus, t0, gain);
        case 'nightswallow_e_veil':
          return this.playNightswallowEVeil(ctx, bus, t0, gain);
        case 'nightswallow_r_execute':
          return this.playNightswallowRExecute(ctx, bus, t0, gain);
        case 'altar_ally_captured':
          return this.playAltarAllyCaptured(ctx, bus, t0, gain);
        case 'altar_enemy_captured':
          return this.playAltarEnemyCaptured(ctx, bus, t0, gain);
        case 'altar_skylance':
          return this.playAltarSkylance(ctx, bus, t0, gain);
        case 'altar_contested':
          return this.playAltarContested(ctx, bus, t0, gain);
        case 'enemy_channel_alert':
          return this.playEnemyChannelAlert(ctx, bus, t0, gain);
        case 'enemy_channel_interrupt':
          return this.playEnemyChannelInterrupt(ctx, bus, t0, gain);
        case 'boss_danger_telegraph':
          return this.playBossDangerTelegraph(ctx, bus, t0, gain);
        case 'boss_crown_shatter':
          return this.playBossCrownShatter(ctx, bus, t0, gain);
        case 'prep_countdown':
          return this.playPrepCountdown(ctx, bus, t0, gain, pitch);
        case 'ult_ready':
          return this.playUltReady(ctx, bus, t0, gain);
        case 'wave_start':
          return this.playWaveStart(ctx, bus, t0, gain);
        case 'victory':
          return this.playVictory(ctx, bus, t0, gain);
        case 'defeat':
          return this.playDefeat(ctx, bus, t0, gain);
      }
    } catch {
      return 0;
    }
  }

  private getFrequencyBounds(ctx: AudioContext): { maxOsc: number; maxFilter: number } {
    const sampleRate =
      Number.isFinite(ctx.sampleRate) && ctx.sampleRate >= 8000 ? ctx.sampleRate : 44100;
    const nyquist = sampleRate * 0.5;
    return {
      maxOsc: Math.min(20000, nyquist * 0.95),
      maxFilter: Math.min(18000, nyquist * 0.9),
    };
  }

  private scheduleTone(
    ctx: AudioContext,
    dest: AudioNode,
    spec: {
      type: OscillatorType;
      startTime: number;
      duration: number;
      freqStart: number;
      freqEnd?: number;
      peakGain: number;
      attack?: number;
      hold?: number;
      filterType?: BiquadFilterType;
      filterFreqStart?: number;
      filterFreqEnd?: number;
      filterQ?: number;
    },
  ): void {
    const { maxOsc, maxFilter } = this.getFrequencyBounds(ctx);
    const start = Number.isFinite(spec.startTime) ? Math.max(0, spec.startTime) : 0;
    const dur = clamp(spec.duration, 0.02, 10);
    const end = start + dur;
    const attack = clamp(spec.attack ?? 0.008, 0.002, dur * 0.6);
    const hold = clamp(spec.hold ?? 0, 0, Math.max(0, dur - attack - 0.02));
    const peak = clamp(spec.peakGain, ENV_FLOOR * 2, 1.0);
    const fStart = clamp(spec.freqStart, 20, maxOsc);
    const fEnd = spec.freqEnd !== undefined ? clamp(spec.freqEnd, 20, maxOsc) : fStart;

    const osc = ctx.createOscillator();
    osc.type = spec.type;
    osc.frequency.setValueAtTime(fStart, start);
    if (fEnd !== fStart) {
      osc.frequency.exponentialRampToValueAtTime(fEnd, end);
    }

    const env = ctx.createGain();
    env.gain.setValueAtTime(ENV_FLOOR, start);
    env.gain.linearRampToValueAtTime(peak, start + attack);
    if (hold > 0) {
      env.gain.setValueAtTime(peak, start + attack + hold);
    }
    env.gain.exponentialRampToValueAtTime(ENV_FLOOR, end);
    env.gain.linearRampToValueAtTime(0, end + 0.008);

    let filter: BiquadFilterNode | null = null;
    if (spec.filterType && spec.filterFreqStart !== undefined) {
      filter = ctx.createBiquadFilter();
      filter.type = spec.filterType;
      const cfStart = clamp(spec.filterFreqStart, 40, maxFilter);
      filter.frequency.setValueAtTime(cfStart, start);
      if (spec.filterFreqEnd !== undefined) {
        const cfEnd = clamp(spec.filterFreqEnd, 40, maxFilter);
        if (cfEnd !== cfStart) {
          filter.frequency.exponentialRampToValueAtTime(cfEnd, end);
        }
      }
      if (spec.filterQ !== undefined) {
        filter.Q.setValueAtTime(clamp(spec.filterQ, 0.1, 10), start);
      }
      osc.connect(filter);
      filter.connect(env);
    } else {
      osc.connect(env);
    }

    env.connect(dest);
    osc.onended = () => {
      try {
        osc.disconnect();
        filter?.disconnect();
        env.disconnect();
      } catch {
        // Ignore teardown disconnects.
      }
    };

    osc.start(start);
    osc.stop(end + 0.01);
  }

  private scheduleNoise(
    ctx: AudioContext,
    dest: AudioNode,
    spec: {
      startTime: number;
      duration: number;
      peakGain: number;
      attack?: number;
      filterType: BiquadFilterType;
      freqStart: number;
      freqEnd?: number;
      q?: number;
    },
  ): void {
    if (!this.noiseBuffer) {
      return;
    }

    const { maxFilter } = this.getFrequencyBounds(ctx);
    const start = Number.isFinite(spec.startTime) ? Math.max(0, spec.startTime) : 0;
    const dur = clamp(spec.duration, 0.02, 10);
    const end = start + dur;
    const attack = clamp(spec.attack ?? 0.008, 0.002, dur * 0.6);
    const peak = clamp(spec.peakGain, ENV_FLOOR * 2, 1.0);

    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;

    const filter = ctx.createBiquadFilter();
    filter.type = spec.filterType;
    const cfStart = clamp(spec.freqStart, 40, maxFilter);
    filter.frequency.setValueAtTime(cfStart, start);
    if (spec.freqEnd !== undefined) {
      const cfEnd = clamp(spec.freqEnd, 40, maxFilter);
      if (cfEnd !== cfStart) {
        filter.frequency.exponentialRampToValueAtTime(cfEnd, end);
      }
    }
    filter.Q.setValueAtTime(clamp(spec.q ?? 1.2, 0.1, 10), start);

    const env = ctx.createGain();
    env.gain.setValueAtTime(ENV_FLOOR, start);
    env.gain.linearRampToValueAtTime(peak, start + attack);
    env.gain.exponentialRampToValueAtTime(ENV_FLOOR, end);
    env.gain.linearRampToValueAtTime(0, end + 0.008);

    src.connect(filter);
    filter.connect(env);
    env.connect(dest);

    src.onended = () => {
      try {
        src.disconnect();
        filter.disconnect();
        env.disconnect();
      } catch {
        // Ignore teardown disconnects.
      }
    };

    const bufferDuration =
      Number.isFinite(this.noiseBuffer.duration) && this.noiseBuffer.duration > 0
        ? this.noiseBuffer.duration
        : 1;
    const offset = (this.noiseOffsetCursor++ * 0.173) % bufferDuration;
    src.start(start, offset);
    src.stop(end + 0.01);
  }

  private playPlayerHit(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
    pitch: number,
  ): number {
    // Focused soft percussive thump + crisp tap
    this.scheduleTone(ctx, bus, {
      type: 'triangle',
      startTime: t0,
      duration: 0.085,
      freqStart: 190 * pitch,
      freqEnd: 66 * pitch,
      peakGain: 0.26 * gain,
      attack: 0.004,
      filterType: 'lowpass',
      filterFreqStart: 1200,
      filterFreqEnd: 280,
    });
    this.scheduleNoise(ctx, bus, {
      startTime: t0,
      duration: 0.035,
      peakGain: 0.1 * gain,
      attack: 0.003,
      filterType: 'bandpass',
      freqStart: 1150 * pitch,
      freqEnd: 600 * pitch,
      q: 1.4,
    });
    return 0.095;
  }

  private playUnitHit(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
    pitch: number,
  ): number {
    // Subtle, unobtrusive battlefield thump
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0,
      duration: 0.075,
      freqStart: 145 * pitch,
      freqEnd: 56 * pitch,
      peakGain: 0.14 * gain,
      attack: 0.005,
    });
    return 0.085;
  }

  private playSkillQ(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
    pitch: number,
  ): number {
    // Bright astral slash sweep
    this.scheduleTone(ctx, bus, {
      type: 'triangle',
      startTime: t0,
      duration: 0.21,
      freqStart: 540 * pitch,
      freqEnd: 1480 * pitch,
      peakGain: 0.21 * gain,
      attack: 0.008,
      filterType: 'lowpass',
      filterFreqStart: 3600,
      filterFreqEnd: 1200,
    });
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0 + 0.02,
      duration: 0.17,
      freqStart: 1760 * pitch,
      freqEnd: 1174.66 * pitch,
      peakGain: 0.1 * gain,
      attack: 0.008,
    });
    this.scheduleNoise(ctx, bus, {
      startTime: t0,
      duration: 0.15,
      peakGain: 0.09 * gain,
      attack: 0.01,
      filterType: 'bandpass',
      freqStart: 1600,
      freqEnd: 4200,
      q: 2.2,
    });
    return 0.23;
  }

  private playSkillW(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
    pitch: number,
  ): number {
    // Warm brass shield chime (D4 + A4 + shimmering A5)
    this.scheduleTone(ctx, bus, {
      type: 'triangle',
      startTime: t0,
      duration: 0.42,
      freqStart: 293.66 * pitch,
      peakGain: 0.22 * gain,
      attack: 0.012,
      filterType: 'lowpass',
      filterFreqStart: 1500,
      filterFreqEnd: 620,
      filterQ: 1.2,
    });
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0 + 0.02,
      duration: 0.36,
      freqStart: 440.0 * pitch,
      peakGain: 0.15 * gain,
      attack: 0.012,
    });
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0 + 0.035,
      duration: 0.24,
      freqStart: 880.0 * pitch,
      peakGain: 0.08 * gain,
      attack: 0.01,
    });
    return 0.44;
  }

  private playSkillE(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
    pitch: number,
  ): number {
    // Airy star-step whoosh + octave starlight tail
    this.scheduleNoise(ctx, bus, {
      startTime: t0,
      duration: 0.24,
      peakGain: 0.17 * gain,
      attack: 0.03,
      filterType: 'bandpass',
      freqStart: 500,
      freqEnd: 2400,
      q: 1.8,
    });
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0 + 0.015,
      duration: 0.21,
      freqStart: 587.33 * pitch,
      freqEnd: 1174.66 * pitch,
      peakGain: 0.12 * gain,
      attack: 0.02,
    });
    return 0.26;
  }

  private playSkillR(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
    pitch: number,
  ): number {
    // Deep resonant meteor bass + brass body + astral shimmer chord
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0,
      duration: 0.85,
      freqStart: 132 * pitch,
      freqEnd: 42 * pitch,
      peakGain: 0.34 * gain,
      attack: 0.015,
    });
    this.scheduleTone(ctx, bus, {
      type: 'sawtooth',
      startTime: t0,
      duration: 0.72,
      freqStart: 73.42 * pitch,
      freqEnd: 55.0 * pitch,
      peakGain: 0.15 * gain,
      attack: 0.02,
      filterType: 'lowpass',
      filterFreqStart: 680,
      filterFreqEnd: 140,
      filterQ: 2.0,
    });
    this.scheduleNoise(ctx, bus, {
      startTime: t0 + 0.01,
      duration: 0.36,
      peakGain: 0.14 * gain,
      attack: 0.012,
      filterType: 'lowpass',
      freqStart: 950,
      freqEnd: 200,
      q: 1.2,
    });

    const shimmerNotes = [587.33, 880.0, 1174.66, 1479.98];
    for (let i = 0; i < shimmerNotes.length; i++) {
      this.scheduleTone(ctx, bus, {
        type: 'sine',
        startTime: t0 + 0.06 + i * 0.03,
        duration: 0.82 - i * 0.04,
        freqStart: shimmerNotes[i] * pitch,
        peakGain: 0.065 * gain,
        attack: 0.07,
      });
    }
    return 0.96;
  }

  private playLastHit(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
    pitch: number,
  ): number {
    // Crisp golden coin harmonic double-chime (A5 -> D6)
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0,
      duration: 0.17,
      freqStart: 880.0 * pitch,
      peakGain: 0.2 * gain,
      attack: 0.005,
    });
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0,
      duration: 0.11,
      freqStart: 1760.0 * pitch,
      peakGain: 0.07 * gain,
      attack: 0.004,
    });
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0 + 0.065,
      duration: 0.26,
      freqStart: 1174.66 * pitch,
      peakGain: 0.22 * gain,
      attack: 0.005,
    });
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0 + 0.065,
      duration: 0.18,
      freqStart: 2349.32 * pitch,
      peakGain: 0.075 * gain,
      attack: 0.004,
    });
    return 0.34;
  }

  private playKill(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
    pitch: number,
  ): number {
    // Short low-pass burst + soft dark pop
    this.scheduleNoise(ctx, bus, {
      startTime: t0,
      duration: 0.15,
      peakGain: 0.17 * gain,
      attack: 0.006,
      filterType: 'lowpass',
      freqStart: 920 * pitch,
      freqEnd: 190 * pitch,
      q: 1.2,
    });
    this.scheduleTone(ctx, bus, {
      type: 'triangle',
      startTime: t0,
      duration: 0.11,
      freqStart: 160 * pitch,
      freqEnd: 52 * pitch,
      peakGain: 0.13 * gain,
      attack: 0.005,
    });
    return 0.17;
  }

  private playLevelUp(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Ascending D major pentatonic brass arpeggio: D4, F#4, A4, B4, D5
    const notes = [293.66, 369.99, 440.0, 493.88, 587.33];
    const step = 0.075;
    for (let i = 0; i < notes.length; i++) {
      const isFinal = i === notes.length - 1;
      const start = t0 + i * step;
      const duration = isFinal ? 0.52 : 0.28;
      this.scheduleTone(ctx, bus, {
        type: 'sawtooth',
        startTime: start,
        duration,
        freqStart: notes[i],
        peakGain: (isFinal ? 0.16 : 0.12) * gain,
        attack: 0.015,
        filterType: 'lowpass',
        filterFreqStart: isFinal ? 2000 : 1500,
        filterFreqEnd: 720,
        filterQ: 1.0,
      });
      this.scheduleTone(ctx, bus, {
        type: 'triangle',
        startTime: start,
        duration: duration * 0.9,
        freqStart: notes[i] * 2,
        peakGain: (isFinal ? 0.11 : 0.06) * gain,
        attack: 0.012,
      });
    }
    return step * (notes.length - 1) + 0.55;
  }

  private playTowerDestroyed(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Low stone rumble + falling bronze beacon chime
    this.scheduleNoise(ctx, bus, {
      startTime: t0,
      duration: 0.95,
      peakGain: 0.24 * gain,
      attack: 0.02,
      filterType: 'lowpass',
      freqStart: 480,
      freqEnd: 85,
      q: 1.4,
    });
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0,
      duration: 0.82,
      freqStart: 96,
      freqEnd: 36,
      peakGain: 0.28 * gain,
      attack: 0.015,
    });

    const fallingBell = [587.33, 440.0, 293.66];
    for (let i = 0; i < fallingBell.length; i++) {
      const start = t0 + 0.06 + i * 0.17;
      this.scheduleTone(ctx, bus, {
        type: 'triangle',
        startTime: start,
        duration: 0.55,
        freqStart: fallingBell[i],
        freqEnd: fallingBell[i] * 0.985,
        peakGain: (0.16 - i * 0.02) * gain,
        attack: 0.01,
        filterType: 'lowpass',
        filterFreqStart: 1800,
        filterFreqEnd: 500,
      });
      this.scheduleTone(ctx, bus, {
        type: 'sine',
        startTime: start,
        duration: 0.38,
        freqStart: fallingBell[i] * 2.01,
        peakGain: 0.055 * gain,
        attack: 0.008,
      });
    }
    return 1.05;
  }

  private playTowerRebuildStarted(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Crisp brass masonry anvil double-chime signaling rebuild construction started
    const strikes = [
      { delay: 0, freq: 392.0, dur: 0.24 },
      { delay: 0.11, freq: 523.25, dur: 0.36 },
    ];
    for (let i = 0; i < strikes.length; i++) {
      const s = strikes[i];
      this.scheduleTone(ctx, bus, {
        type: 'triangle',
        startTime: t0 + s.delay,
        duration: s.dur,
        freqStart: s.freq,
        peakGain: 0.2 * gain,
        attack: 0.006,
        filterType: 'lowpass',
        filterFreqStart: 2400,
        filterFreqEnd: 900,
      });
      this.scheduleTone(ctx, bus, {
        type: 'sine',
        startTime: t0 + s.delay,
        duration: s.dur * 0.85,
        freqStart: s.freq * 2.0,
        peakGain: 0.075 * gain,
        attack: 0.004,
      });
    }
    return 0.52;
  }

  private playTowerRepaired(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Crisp brass masonry repair fourth (A4 -> D5) with light harmonic sparkle
    const strikes = [
      { delay: 0, freq: 440.0, dur: 0.18 },
      { delay: 0.085, freq: 587.33, dur: 0.28 },
    ];
    for (let i = 0; i < strikes.length; i++) {
      const s = strikes[i];
      this.scheduleTone(ctx, bus, {
        type: 'triangle',
        startTime: t0 + s.delay,
        duration: s.dur,
        freqStart: s.freq,
        peakGain: 0.17 * gain,
        attack: 0.005,
        filterType: 'lowpass',
        filterFreqStart: 2600,
        filterFreqEnd: 1100,
      });
      this.scheduleTone(ctx, bus, {
        type: 'sine',
        startTime: t0 + s.delay,
        duration: s.dur * 0.8,
        freqStart: s.freq * 2.0,
        peakGain: 0.06 * gain,
        attack: 0.004,
      });
    }
    return 0.4;
  }

  private playTowerUpgraded(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Ascending celestial brass triad (D4 -> A4 -> D5) celebrating watchtower fortification
    const triad = [293.66, 440.0, 587.33];
    for (let i = 0; i < triad.length; i++) {
      const start = t0 + i * 0.075;
      this.scheduleTone(ctx, bus, {
        type: 'triangle',
        startTime: start,
        duration: 0.42,
        freqStart: triad[i],
        peakGain: (0.16 + i * 0.02) * gain,
        attack: 0.007,
        filterType: 'lowpass',
        filterFreqStart: 3000,
        filterFreqEnd: 1200,
      });
      this.scheduleTone(ctx, bus, {
        type: 'sine',
        startTime: start,
        duration: 0.34,
        freqStart: triad[i] * 2.0,
        peakGain: 0.065 * gain,
        attack: 0.005,
      });
    }
    return 0.65;
  }

  private playItemBought(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Crisp brass coin-clink + bright star-anvil tap for Tier-1 basic purchase
    const notes = [
      { delay: 0, freq: 659.25, dur: 0.14 },
      { delay: 0.055, freq: 987.77, dur: 0.2 },
    ];
    for (let i = 0; i < notes.length; i++) {
      const n = notes[i];
      this.scheduleTone(ctx, bus, {
        type: 'triangle',
        startTime: t0 + n.delay,
        duration: n.dur,
        freqStart: n.freq,
        peakGain: (0.14 + i * 0.02) * gain,
        attack: 0.004,
        filterType: 'highpass',
        filterFreqStart: 320,
      });
    }
    return 0.28;
  }

  private playItemCrafted(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Satisfying star-forge hammer strike + radiant rising fifth-octave harmonic shimmer for 2-to-1 Tier-2 craft
    const forge = [587.33, 880.0, 1174.66];
    for (let i = 0; i < forge.length; i++) {
      const start = t0 + i * 0.065;
      this.scheduleTone(ctx, bus, {
        type: 'triangle',
        startTime: start,
        duration: 0.36,
        freqStart: forge[i],
        peakGain: (0.15 + i * 0.02) * gain,
        attack: 0.005,
        filterType: 'lowpass',
        filterFreqStart: 3600,
        filterFreqEnd: 1500,
      });
      this.scheduleTone(ctx, bus, {
        type: 'sine',
        startTime: start,
        duration: 0.28,
        freqStart: forge[i] * 1.5,
        peakGain: 0.055 * gain,
        attack: 0.004,
      });
    }
    this.scheduleNoise(ctx, bus, {
      startTime: t0,
      duration: 0.09,
      peakGain: 0.065 * gain,
      attack: 0.003,
      filterType: 'bandpass',
      freqStart: 2800,
      freqEnd: 4600,
      q: 2.2,
    });
    return 0.56;
  }

  private playItemSold(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Light brass coin refund cascade (G5 -> E5 -> C6)
    const coins = [
      { delay: 0, freq: 783.99, dur: 0.11 },
      { delay: 0.055, freq: 659.25, dur: 0.12 },
      { delay: 0.11, freq: 1046.5, dur: 0.18 },
    ];
    for (let i = 0; i < coins.length; i++) {
      const c = coins[i];
      this.scheduleTone(ctx, bus, {
        type: 'sine',
        startTime: t0 + c.delay,
        duration: c.dur,
        freqStart: c.freq,
        peakGain: (0.13 + i * 0.015) * gain,
        attack: 0.004,
      });
    }
    return 0.32;
  }

  private playDoctrineSelected(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Solemn astral-brass strategic decree chord (A3 + E4 + B4 -> E5 harmonic bloom)
    const chord = [
      { delay: 0, freq: 220.0, dur: 0.62, peak: 0.14 },
      { delay: 0.04, freq: 329.63, dur: 0.58, peak: 0.15 },
      { delay: 0.08, freq: 493.88, dur: 0.54, peak: 0.15 },
      { delay: 0.14, freq: 659.25, dur: 0.58, peak: 0.17 },
    ];
    for (let i = 0; i < chord.length; i++) {
      const note = chord[i];
      this.scheduleTone(ctx, bus, {
        type: 'triangle',
        startTime: t0 + note.delay,
        duration: note.dur,
        freqStart: note.freq,
        peakGain: note.peak * gain,
        attack: 0.01,
        filterType: 'lowpass',
        filterFreqStart: 2800,
        filterFreqEnd: 1100,
      });
      this.scheduleTone(ctx, bus, {
        type: 'sine',
        startTime: t0 + note.delay,
        duration: note.dur * 0.85,
        freqStart: note.freq * 2.0,
        peakGain: note.peak * 0.36 * gain,
        attack: 0.008,
      });
    }
    return 0.78;
  }

  private playBossSpawned(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Deep ominous bronze war-horn fifth (G2 -> D3) + low siege drum announcing Milestone Boss arrival
    const horn = [
      { delay: 0, freq: 98.0, dur: 0.62, peak: 0.2 },
      { delay: 0.24, freq: 146.83, dur: 0.68, peak: 0.22 },
    ];
    for (let i = 0; i < horn.length; i++) {
      const h = horn[i];
      this.scheduleTone(ctx, bus, {
        type: 'sawtooth',
        startTime: t0 + h.delay,
        duration: h.dur,
        freqStart: h.freq,
        freqEnd: h.freq * 0.992,
        peakGain: h.peak * gain,
        attack: 0.04,
        filterType: 'lowpass',
        filterFreqStart: 820,
        filterFreqEnd: 340,
      });
      this.scheduleTone(ctx, bus, {
        type: 'triangle',
        startTime: t0 + h.delay,
        duration: h.dur,
        freqStart: h.freq * 2.0,
        peakGain: 0.09 * gain,
        attack: 0.03,
        filterType: 'lowpass',
        filterFreqStart: 1200,
        filterFreqEnd: 460,
      });
    }
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0,
      duration: 0.36,
      freqStart: 78.0,
      freqEnd: 44.0,
      peakGain: 0.24 * gain,
      attack: 0.008,
    });
    return 0.98;
  }

  private playBossSlain(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Triumphant ascending golden citadel brass fanfare (D4 -> A4 -> D5 -> F#5 -> A5)
    const fanfare = [
      { delay: 0, freq: 293.66, dur: 0.32, peak: 0.16 },
      { delay: 0.09, freq: 440.0, dur: 0.34, peak: 0.17 },
      { delay: 0.18, freq: 587.33, dur: 0.42, peak: 0.18 },
      { delay: 0.28, freq: 739.99, dur: 0.48, peak: 0.18 },
      { delay: 0.38, freq: 880.0, dur: 0.62, peak: 0.2 },
    ];
    for (let i = 0; i < fanfare.length; i++) {
      const f = fanfare[i];
      this.scheduleTone(ctx, bus, {
        type: 'triangle',
        startTime: t0 + f.delay,
        duration: f.dur,
        freqStart: f.freq,
        peakGain: f.peak * gain,
        attack: 0.008,
        filterType: 'lowpass',
        filterFreqStart: 3200,
        filterFreqEnd: 1300,
      });
      this.scheduleTone(ctx, bus, {
        type: 'sine',
        startTime: t0 + f.delay + 0.01,
        duration: f.dur * 0.85,
        freqStart: f.freq * 1.5,
        peakGain: 0.055 * gain,
        attack: 0.008,
      });
    }
    return 1.05;
  }

  private playBeastAwakened(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Mystical emerald woodland shimmer (E5 -> B5 -> G#5 -> E6) announcing W6/12/18 Night Beast awakening
    const notes = [659.25, 987.77, 830.61, 1318.51];
    for (let i = 0; i < notes.length; i++) {
      const start = t0 + i * 0.075;
      this.scheduleTone(ctx, bus, {
        type: 'sine',
        startTime: start,
        duration: 0.46,
        freqStart: notes[i],
        peakGain: (0.12 + i * 0.012) * gain,
        attack: 0.014,
      });
      this.scheduleTone(ctx, bus, {
        type: 'triangle',
        startTime: start + 0.015,
        duration: 0.34,
        freqStart: notes[i] * 0.5,
        peakGain: 0.065 * gain,
        attack: 0.012,
        filterType: 'lowpass',
        filterFreqStart: 1800,
        filterFreqEnd: 700,
      });
    }
    return 0.76;
  }

  private playBeaconUnderAttack(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Urgent deep double bronze alarm bell (E4 -> C4) signaling direct enemy hits on the Beacon
    const tolls = [
      { delay: 0, freq: 329.63, overtone: 659.25, dur: 0.28 },
      { delay: 0.18, freq: 261.63, overtone: 523.25, dur: 0.38 },
    ];
    for (let i = 0; i < tolls.length; i++) {
      const toll = tolls[i];
      this.scheduleTone(ctx, bus, {
        type: 'triangle',
        startTime: t0 + toll.delay,
        duration: toll.dur,
        freqStart: toll.freq,
        peakGain: 0.21 * gain,
        attack: 0.005,
        filterType: 'lowpass',
        filterFreqStart: 2400,
        filterFreqEnd: 780,
      });
      this.scheduleTone(ctx, bus, {
        type: 'sine',
        startTime: t0 + toll.delay,
        duration: toll.dur * 0.8,
        freqStart: toll.overtone,
        peakGain: 0.1 * gain,
        attack: 0.004,
      });
    }
    return 0.62;
  }

  private playTowerRebuilt(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Rising golden watchtower harmonic triad signaling rebuild completed
    const risingBell = [440.0, 554.37, 659.25, 880.0];
    for (let i = 0; i < risingBell.length; i++) {
      const start = t0 + i * 0.085;
      this.scheduleTone(ctx, bus, {
        type: 'triangle',
        startTime: start,
        duration: 0.52,
        freqStart: risingBell[i],
        peakGain: (0.16 + i * 0.015) * gain,
        attack: 0.008,
        filterType: 'lowpass',
        filterFreqStart: 2800,
        filterFreqEnd: 1100,
      });
      this.scheduleTone(ctx, bus, {
        type: 'sine',
        startTime: start,
        duration: 0.4,
        freqStart: risingBell[i] * 2.0,
        peakGain: 0.06 * gain,
        attack: 0.006,
      });
    }
    return 0.85;
  }

  private playBeastSlain(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Shimmering emerald-horn pentatonic chord celebrating 60s teamwide Woodland Beast blessing
    const chord = [392.0, 493.88, 587.33, 783.99];
    for (let i = 0; i < chord.length; i++) {
      const start = t0 + i * 0.065;
      this.scheduleTone(ctx, bus, {
        type: 'triangle',
        startTime: start,
        duration: 0.62,
        freqStart: chord[i],
        peakGain: (0.17 + i * 0.015) * gain,
        attack: 0.01,
        filterType: 'lowpass',
        filterFreqStart: 3200,
        filterFreqEnd: 1200,
      });
      this.scheduleTone(ctx, bus, {
        type: 'sine',
        startTime: start + 0.02,
        duration: 0.5,
        freqStart: chord[i] * 1.5,
        peakGain: 0.065 * gain,
        attack: 0.012,
      });
    }
    return 0.92;
  }

  private playLaneLeak(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Urgent yet warm double-pulse bronze watch-bell chime (D5 -> A4) signaling leaking enemies
    const pulses = [
      { delay: 0, freq: 587.33, overtone: 880.0, dur: 0.28 },
      { delay: 0.16, freq: 440.0, overtone: 659.25, dur: 0.38 },
    ];
    for (let i = 0; i < pulses.length; i++) {
      const p = pulses[i];
      this.scheduleTone(ctx, bus, {
        type: 'triangle',
        startTime: t0 + p.delay,
        duration: p.dur,
        freqStart: p.freq,
        freqEnd: p.freq * 0.992,
        peakGain: 0.2 * gain,
        attack: 0.008,
        filterType: 'lowpass',
        filterFreqStart: 2200,
        filterFreqEnd: 780,
      });
      this.scheduleTone(ctx, bus, {
        type: 'sine',
        startTime: t0 + p.delay,
        duration: p.dur * 0.85,
        freqStart: p.overtone,
        peakGain: 0.08 * gain,
        attack: 0.006,
      });
    }
    return 0.58;
  }

  private playHeroDowned(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Somber descending bronze cadence (D4 -> A3 -> F3) + soft low toll signaling an allied hero fell
    const notes: ReadonlyArray<{ delay: number; freq: number; dur: number; peak: number }> = [
      { delay: 0, freq: 293.66, dur: 0.24, peak: 0.14 },
      { delay: 0.11, freq: 220.0, dur: 0.28, peak: 0.14 },
      { delay: 0.23, freq: 174.61, dur: 0.44, peak: 0.16 },
    ];
    for (let i = 0; i < notes.length; i++) {
      const n = notes[i];
      this.scheduleTone(ctx, bus, {
        type: 'triangle',
        startTime: t0 + n.delay,
        duration: n.dur,
        freqStart: n.freq,
        freqEnd: n.freq * 0.985,
        peakGain: n.peak * gain,
        attack: 0.015,
        filterType: 'lowpass',
        filterFreqStart: 1200,
        filterFreqEnd: 460,
        filterQ: 1.2,
      });
    }
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0,
      duration: 0.36,
      freqStart: 110,
      freqEnd: 62,
      peakGain: 0.16 * gain,
      attack: 0.008,
    });
    return 0.72;
  }

  private playHeroRevived(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Uplifting crystalline starlight triad (D5 -> A5 -> D6) signaling hero rebirth
    const chimes: ReadonlyArray<{ delay: number; freq: number; dur: number; peak: number }> = [
      { delay: 0, freq: 587.33, dur: 0.26, peak: 0.11 },
      { delay: 0.07, freq: 880.0, dur: 0.3, peak: 0.12 },
      { delay: 0.14, freq: 1174.66, dur: 0.42, peak: 0.13 },
    ];
    for (let i = 0; i < chimes.length; i++) {
      const c = chimes[i];
      this.scheduleTone(ctx, bus, {
        type: i === 2 ? 'sine' : 'triangle',
        startTime: t0 + c.delay,
        duration: c.dur,
        freqStart: c.freq,
        peakGain: c.peak * gain,
        attack: 0.01,
      });
    }
    return 0.6;
  }

  private playItemLifelineProc(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Bastion Aegis Lifeline ("星磐卫盾·镇岳"): resonant golden shield chord (A3 + E4 + A4 + C#5) + crystalline ring
    const voices: ReadonlyArray<{ delay: number; freq: number; dur: number; peak: number; type: OscillatorType }> = [
      { delay: 0, freq: 220.0, dur: 0.44, peak: 0.14, type: 'triangle' },
      { delay: 0.02, freq: 329.63, dur: 0.42, peak: 0.12, type: 'triangle' },
      { delay: 0.05, freq: 440.0, dur: 0.4, peak: 0.12, type: 'sine' },
      { delay: 0.08, freq: 554.37, dur: 0.46, peak: 0.11, type: 'sine' },
      { delay: 0.11, freq: 1108.73, dur: 0.34, peak: 0.07, type: 'sine' },
    ];
    for (let i = 0; i < voices.length; i++) {
      const v = voices[i];
      this.scheduleTone(ctx, bus, {
        type: v.type,
        startTime: t0 + v.delay,
        duration: v.dur,
        freqStart: v.freq,
        peakGain: v.peak * gain,
        attack: 0.008,
      });
    }
    return 0.58;
  }

  private playItemUnyieldingProc(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Resilient Cloak Unyielding Mend ("坚韧战袍·不屈"): warm emerald restorative triad (G4 -> B4 -> D5)
    const notes: ReadonlyArray<{ delay: number; freq: number; dur: number; peak: number }> = [
      { delay: 0, freq: 392.0, dur: 0.24, peak: 0.11 },
      { delay: 0.07, freq: 493.88, dur: 0.28, peak: 0.11 },
      { delay: 0.14, freq: 587.33, dur: 0.36, peak: 0.12 },
    ];
    for (let i = 0; i < notes.length; i++) {
      const n = notes[i];
      this.scheduleTone(ctx, bus, {
        type: i === 2 ? 'sine' : 'triangle',
        startTime: t0 + n.delay,
        duration: n.dur,
        freqStart: n.freq,
        peakGain: n.peak * gain,
        attack: 0.012,
      });
    }
    return 0.54;
  }

  private playUiVolumePreview(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Crisp bronze-chime fifth (A4 -> E5) for pause volume slider & unmute loudness preview
    this.scheduleTone(ctx, bus, {
      type: 'triangle',
      startTime: t0,
      duration: 0.15,
      freqStart: 440.0,
      peakGain: 0.13 * gain,
      attack: 0.008,
    });
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0 + 0.035,
      duration: 0.18,
      freqStart: 659.25,
      peakGain: 0.11 * gain,
      attack: 0.008,
    });
    return 0.22;
  }

  private playWaveStart(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Deep brass war-horn fifth (D2 + A2 + warm D3 presence)
    const hornVoices: ReadonlyArray<{
      type: OscillatorType;
      freq: number;
      delay: number;
      peak: number;
      cutoffStart: number;
      cutoffEnd: number;
    }> = [
      { type: 'sawtooth', freq: 73.42, delay: 0, peak: 0.16, cutoffStart: 320, cutoffEnd: 680 },
      { type: 'sawtooth', freq: 73.85, delay: 0.01, peak: 0.12, cutoffStart: 300, cutoffEnd: 640 },
      { type: 'sawtooth', freq: 110.0, delay: 0.05, peak: 0.15, cutoffStart: 360, cutoffEnd: 780 },
      { type: 'triangle', freq: 146.83, delay: 0.02, peak: 0.14, cutoffStart: 500, cutoffEnd: 900 },
    ];

    for (let i = 0; i < hornVoices.length; i++) {
      const v = hornVoices[i];
      this.scheduleTone(ctx, bus, {
        type: v.type,
        startTime: t0 + v.delay,
        duration: 1.2 - v.delay,
        freqStart: v.freq,
        peakGain: v.peak * gain,
        attack: 0.2,
        hold: 0.42,
        filterType: 'lowpass',
        filterFreqStart: v.cutoffStart,
        filterFreqEnd: v.cutoffEnd,
        filterQ: 1.5,
      });
    }
    return 1.25;
  }

  private playVictory(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Triumphant radiant D-major brass + astral chord
    const brassChord = [146.83, 293.66, 369.99, 440.0, 587.33];
    for (let i = 0; i < brassChord.length; i++) {
      const delay = i * 0.065;
      this.scheduleTone(ctx, bus, {
        type: i === 0 ? 'sawtooth' : 'triangle',
        startTime: t0 + delay,
        duration: 1.5 - delay,
        freqStart: brassChord[i],
        peakGain: (i === 0 ? 0.14 : 0.12) * gain,
        attack: 0.09,
        hold: 0.36,
        filterType: 'lowpass',
        filterFreqStart: 1600,
        filterFreqEnd: 820,
        filterQ: 1.0,
      });
    }
    // Celestial high shimmer fifth (F#5 + A5)
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0 + 0.22,
      duration: 1.35,
      freqStart: 739.99,
      peakGain: 0.08 * gain,
      attack: 0.12,
      hold: 0.25,
    });
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0 + 0.28,
      duration: 1.3,
      freqStart: 880.0,
      peakGain: 0.09 * gain,
      attack: 0.14,
      hold: 0.25,
    });
    return 1.62;
  }

  private playDefeat(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Somber D-minor low chord + descending muted chime (F4 -> E4 -> D4)
    const minorBed = [146.83, 174.61, 220.0];
    for (let i = 0; i < minorBed.length; i++) {
      this.scheduleTone(ctx, bus, {
        type: i === 0 ? 'sawtooth' : 'triangle',
        startTime: t0 + i * 0.05,
        duration: 1.5,
        freqStart: minorBed[i],
        freqEnd: minorBed[i] * 0.99,
        peakGain: 0.12 * gain,
        attack: 0.14,
        hold: 0.32,
        filterType: 'lowpass',
        filterFreqStart: 760,
        filterFreqEnd: 260,
        filterQ: 1.0,
      });
    }

    const sighNotes = [349.23, 329.63, 293.66]; // F4 -> E4 -> D4
    for (let i = 0; i < sighNotes.length; i++) {
      const start = t0 + 0.12 + i * 0.26;
      this.scheduleTone(ctx, bus, {
        type: 'sine',
        startTime: start,
        duration: i === 2 ? 0.9 : 0.42,
        freqStart: sighNotes[i],
        peakGain: 0.11 * gain,
        attack: 0.04,
      });
    }
    return 1.62;
  }

  private playSanctuaryCast(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Beat 1 ("长明庇护"): crisp lantern bell chime + warm perfect-fifth chord (C5 + G5 + D6, 14ms attack, ~1.0s tail)
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0,
      duration: 0.44,
      freqStart: 1046.5, // C6 crisp chime strike
      peakGain: 0.14 * gain,
      attack: 0.008,
    });
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0,
      duration: 0.28,
      freqStart: 2093.0, // C7 bell overtone
      peakGain: 0.055 * gain,
      attack: 0.006,
    });
    // Subtle warm anchor (C4)
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0,
      duration: 0.88,
      freqStart: 261.63,
      peakGain: 0.09 * gain,
      attack: 0.014,
      hold: 0.16,
    });
    // Open perfect-fifth sanctuary chord: C5 (523.25) + G5 (783.99) + D6 (1174.66)
    const chord = [
      { freq: 523.25, type: 'triangle' as const, level: 0.14, delay: 0, dur: 1.0 },
      { freq: 783.99, type: 'triangle' as const, level: 0.13, delay: 0.012, dur: 0.98 },
      { freq: 1174.66, type: 'sine' as const, level: 0.11, delay: 0.024, dur: 0.96 },
    ];
    for (let i = 0; i < chord.length; i++) {
      const n = chord[i];
      this.scheduleTone(ctx, bus, {
        type: n.type,
        startTime: t0 + n.delay,
        duration: n.dur,
        freqStart: n.freq,
        peakGain: n.level * gain,
        attack: 0.014,
        hold: 0.15,
        filterType: n.type === 'triangle' ? 'lowpass' : undefined,
        filterFreqStart: n.type === 'triangle' ? 2800 : undefined,
        filterFreqEnd: n.type === 'triangle' ? 1150 : undefined,
      });
    }
    return 1.04;
  }

  private playSanctuaryDeflect(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Beat 2a ("长明抵挡"): crystalline parry ping (880Hz -> 1319Hz) + crisp shimmer transient
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0,
      duration: 0.17,
      freqStart: 880.0,
      freqEnd: 1318.51,
      peakGain: 0.18 * gain,
      attack: 0.004,
    });
    this.scheduleTone(ctx, bus, {
      type: 'triangle',
      startTime: t0 + 0.01,
      duration: 0.14,
      freqStart: 1975.53,
      freqEnd: 2637.02,
      peakGain: 0.075 * gain,
      attack: 0.003,
    });
    this.scheduleNoise(ctx, bus, {
      startTime: t0,
      duration: 0.045,
      peakGain: 0.065 * gain,
      attack: 0.002,
      filterType: 'bandpass',
      freqStart: 3200,
      freqEnd: 4800,
      q: 2.2,
    });
    return 0.2;
  }

  private playSanctuaryClutchSave(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Beat 2b ("绝境救下"): ascending radiant C-major triad arpeggio (C6 -> E6 -> G6, 55ms spacing)
    const arpeggio = [
      { high: 1046.5, warm: 523.25 }, // C6 / C5
      { high: 1318.51, warm: 659.25 }, // E6 / E5
      { high: 1567.98, warm: 783.99 }, // G6 / G5
    ];
    for (let i = 0; i < arpeggio.length; i++) {
      const start = t0 + i * 0.055;
      const isTop = i === arpeggio.length - 1;
      this.scheduleTone(ctx, bus, {
        type: 'sine',
        startTime: start,
        duration: isTop ? 0.56 : 0.34,
        freqStart: arpeggio[i].high,
        peakGain: (isTop ? 0.2 : 0.16) * gain,
        attack: 0.008,
        hold: isTop ? 0.08 : 0.03,
      });
      this.scheduleTone(ctx, bus, {
        type: 'triangle',
        startTime: start,
        duration: isTop ? 0.5 : 0.28,
        freqStart: arpeggio[i].warm,
        peakGain: (isTop ? 0.1 : 0.08) * gain,
        attack: 0.01,
        filterType: 'lowpass',
        filterFreqStart: 2400,
        filterFreqEnd: 1100,
      });
    }
    // Crown shimmer overtone on G6 climax
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0 + 0.115,
      duration: 0.52,
      freqStart: 2093.0, // C7
      peakGain: 0.07 * gain,
      attack: 0.012,
    });
    return 0.72;
  }

  private playSanctuaryBloom(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Beat 3 ("长明绽放"): warm resolving Fmaj9 bloom chord (F4 + C5 + A5 + C6 -> D6)
    const bed = [
      { freq: 349.23, type: 'triangle' as const, delay: 0, level: 0.13, dur: 0.88 }, // F4
      { freq: 523.25, type: 'triangle' as const, delay: 0.025, level: 0.12, dur: 0.84 }, // C5
      { freq: 880.0, type: 'sine' as const, delay: 0.055, level: 0.11, dur: 0.8 }, // A5
      { freq: 1046.5, type: 'sine' as const, delay: 0.085, level: 0.11, dur: 0.72 }, // C6
    ];
    for (let i = 0; i < bed.length; i++) {
      const n = bed[i];
      this.scheduleTone(ctx, bus, {
        type: n.type,
        startTime: t0 + n.delay,
        duration: n.dur,
        freqStart: n.freq,
        peakGain: n.level * gain,
        attack: 0.024,
        hold: 0.16,
        filterType: n.type === 'triangle' ? 'lowpass' : undefined,
        filterFreqStart: n.type === 'triangle' ? 2000 : undefined,
        filterFreqEnd: n.type === 'triangle' ? 920 : undefined,
      });
    }
    // Melodic resolving lift C6 -> D6 (1174.66Hz)
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0 + 0.15,
      duration: 0.74,
      freqStart: 1046.5,
      freqEnd: 1174.66,
      peakGain: 0.12 * gain,
      attack: 0.03,
      hold: 0.14,
    });
    return 0.95;
  }

  private playIronwallQRefund(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Ironwall Q 3+ enemy CD refund ("裂垣返冷"): crisp rising bronze anvil chime (392Hz -> 587Hz)
    this.scheduleTone(ctx, bus, {
      type: 'triangle',
      startTime: t0,
      duration: 0.24,
      freqStart: 392.0,
      freqEnd: 587.33,
      peakGain: 0.18 * gain,
      attack: 0.006,
      filterType: 'lowpass',
      filterFreqStart: 2400,
      filterFreqEnd: 1200,
    });
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0 + 0.045,
      duration: 0.24,
      freqStart: 587.33,
      freqEnd: 1174.66,
      peakGain: 0.13 * gain,
      attack: 0.005,
    });
    this.scheduleNoise(ctx, bus, {
      startTime: t0,
      duration: 0.04,
      peakGain: 0.07 * gain,
      attack: 0.002,
      filterType: 'bandpass',
      freqStart: 2200,
      freqEnd: 3400,
      q: 2.0,
    });
    return 0.3;
  }

  private playIronwallRockWave(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Ironwall 10-stack Passive ("磐岩承压"): heavy stone-fissure bass drop (96Hz -> 38Hz)
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0,
      duration: 0.36,
      freqStart: 96.0,
      freqEnd: 38.0,
      peakGain: 0.24 * gain,
      attack: 0.008,
      hold: 0.04,
    });
    this.scheduleTone(ctx, bus, {
      type: 'triangle',
      startTime: t0,
      duration: 0.28,
      freqStart: 146.83,
      freqEnd: 65.41,
      peakGain: 0.13 * gain,
      attack: 0.008,
      filterType: 'lowpass',
      filterFreqStart: 620,
      filterFreqEnd: 180,
    });
    this.scheduleNoise(ctx, bus, {
      startTime: t0,
      duration: 0.24,
      peakGain: 0.15 * gain,
      attack: 0.005,
      filterType: 'lowpass',
      freqStart: 420,
      freqEnd: 110,
      q: 1.4,
    });
    return 0.4;
  }

  private playIronwallRCast(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Ironwall R Beat 1 ("千钧封岳"): tectonic earth stomp (86Hz -> 32Hz) + bronze stone chord (E3 + B3)
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0,
      duration: 0.62,
      freqStart: 86.0,
      freqEnd: 32.0,
      peakGain: 0.26 * gain,
      attack: 0.01,
      hold: 0.09,
    });
    const stoneChord = [
      { freq: 164.81, delay: 0.015, level: 0.15, dur: 0.84 }, // E3
      { freq: 246.94, delay: 0.035, level: 0.14, dur: 0.82 }, // B3
      { freq: 329.63, delay: 0.055, level: 0.1, dur: 0.78 }, // E4
    ];
    for (let i = 0; i < stoneChord.length; i++) {
      const n = stoneChord[i];
      this.scheduleTone(ctx, bus, {
        type: i === 2 ? 'sine' : 'triangle',
        startTime: t0 + n.delay,
        duration: n.dur,
        freqStart: n.freq,
        peakGain: n.level * gain,
        attack: 0.018,
        hold: 0.16,
        filterType: i < 2 ? 'lowpass' : undefined,
        filterFreqStart: i < 2 ? 1200 : undefined,
        filterFreqEnd: i < 2 ? 420 : undefined,
      });
    }
    this.scheduleNoise(ctx, bus, {
      startTime: t0,
      duration: 0.32,
      peakGain: 0.16 * gain,
      attack: 0.006,
      filterType: 'lowpass',
      freqStart: 540,
      freqEnd: 120,
      q: 1.2,
    });
    return 0.9;
  }

  private playIronwallRTremor(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Ironwall R Beat 2 ("千钧震波"): rhythmic 0.50s seismic pulse (92Hz -> 46Hz)
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0,
      duration: 0.21,
      freqStart: 92.0,
      freqEnd: 46.0,
      peakGain: 0.18 * gain,
      attack: 0.006,
    });
    this.scheduleNoise(ctx, bus, {
      startTime: t0,
      duration: 0.13,
      peakGain: 0.09 * gain,
      attack: 0.004,
      filterType: 'bandpass',
      freqStart: 320,
      freqEnd: 140,
      q: 1.5,
    });
    return 0.24;
  }

  private playIronwallRDetonate(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Ironwall R Beat 3 ("千钧引爆"): Lv12 expiry heavy bronze harmonic chord (110 + 220 + 330 + 440Hz) + shatter burst
    const bronzeChord = [
      { freq: 110.0, type: 'sawtooth' as const, delay: 0, level: 0.16, dur: 0.84 },
      { freq: 220.0, type: 'triangle' as const, delay: 0.014, level: 0.14, dur: 0.8 },
      { freq: 330.0, type: 'triangle' as const, delay: 0.028, level: 0.12, dur: 0.76 },
      { freq: 440.0, type: 'sine' as const, delay: 0.042, level: 0.11, dur: 0.72 },
    ];
    for (let i = 0; i < bronzeChord.length; i++) {
      const n = bronzeChord[i];
      this.scheduleTone(ctx, bus, {
        type: n.type,
        startTime: t0 + n.delay,
        duration: n.dur,
        freqStart: n.freq,
        peakGain: n.level * gain,
        attack: 0.012,
        hold: 0.14,
        filterType: n.type !== 'sine' ? 'lowpass' : undefined,
        filterFreqStart: n.type !== 'sine' ? 1600 : undefined,
        filterFreqEnd: n.type !== 'sine' ? 480 : undefined,
      });
    }
    this.scheduleNoise(ctx, bus, {
      startTime: t0,
      duration: 0.34,
      peakGain: 0.18 * gain,
      attack: 0.005,
      filterType: 'lowpass',
      freqStart: 760,
      freqEnd: 130,
      q: 1.1,
    });
    return 0.88;
  }

  private playWindplumePierceShot(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Windplume 4th-arrow piercing release ("贯风穿刺"): crisp, airy emerald bowstring twang (988->1480Hz + 1319->1760Hz)
    this.scheduleTone(ctx, bus, {
      type: 'triangle',
      startTime: t0,
      duration: 0.14,
      freqStart: 987.77,
      freqEnd: 1479.98,
      peakGain: 0.16 * gain,
      attack: 0.004,
      filterType: 'lowpass',
      filterFreqStart: 3600,
      filterFreqEnd: 1800,
    });
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0 + 0.014,
      duration: 0.13,
      freqStart: 1318.51,
      freqEnd: 1760.0,
      peakGain: 0.12 * gain,
      attack: 0.004,
    });
    this.scheduleNoise(ctx, bus, {
      startTime: t0,
      duration: 0.075,
      peakGain: 0.065 * gain,
      attack: 0.003,
      filterType: 'bandpass',
      freqStart: 2600,
      freqEnd: 4200,
      q: 2.2,
    });
    return 0.18;
  }

  private playWindplumeRSnipe(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Windplume R sniper bonus ("长风远狙"): bright crystalline emerald-gold chime (1047Hz + 1568Hz + 2093Hz)
    const snipeNotes = [
      { freq: 1046.5, type: 'triangle' as const, delay: 0, level: 0.17, dur: 0.34 },
      { freq: 1567.98, type: 'sine' as const, delay: 0.024, level: 0.15, dur: 0.32 },
      { freq: 2093.0, type: 'sine' as const, delay: 0.048, level: 0.09, dur: 0.28 },
    ];
    for (let i = 0; i < snipeNotes.length; i++) {
      const n = snipeNotes[i];
      this.scheduleTone(ctx, bus, {
        type: n.type,
        startTime: t0 + n.delay,
        duration: n.dur,
        freqStart: n.freq,
        peakGain: n.level * gain,
        attack: 0.005,
        hold: 0.04,
        filterType: n.type === 'triangle' ? 'lowpass' : undefined,
        filterFreqStart: n.type === 'triangle' ? 4200 : undefined,
        filterFreqEnd: n.type === 'triangle' ? 1800 : undefined,
      });
    }
    return 0.38;
  }

  private playStarsparkRTelegraph(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Starspark R meteor telegraph ("陨星预警" / "小星陨预警"): rising celestial astrolabe warning (294->587Hz + 440->880Hz)
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0,
      duration: 0.44,
      freqStart: 293.66,
      freqEnd: 587.33,
      peakGain: 0.17 * gain,
      attack: 0.014,
      hold: 0.05,
    });
    this.scheduleTone(ctx, bus, {
      type: 'triangle',
      startTime: t0 + 0.035,
      duration: 0.4,
      freqStart: 440.0,
      freqEnd: 880.0,
      peakGain: 0.13 * gain,
      attack: 0.012,
      filterType: 'lowpass',
      filterFreqStart: 1800,
      filterFreqEnd: 3600,
    });
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0 + 0.08,
      duration: 0.32,
      freqStart: 1174.66,
      freqEnd: 1567.98,
      peakGain: 0.07 * gain,
      attack: 0.01,
    });
    return 0.48;
  }

  private playStarsparkRImpact(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Starspark R meteor impact ("陨星焦坑"): resonant celestial drop (130->42Hz + 392->196Hz + 784->1175Hz) + ember burst
    this.scheduleTone(ctx, bus, {
      type: 'triangle',
      startTime: t0,
      duration: 0.52,
      freqStart: 130.0,
      freqEnd: 42.0,
      peakGain: 0.24 * gain,
      attack: 0.008,
      hold: 0.06,
      filterType: 'lowpass',
      filterFreqStart: 880,
      filterFreqEnd: 220,
    });
    this.scheduleTone(ctx, bus, {
      type: 'sawtooth',
      startTime: t0 + 0.02,
      duration: 0.44,
      freqStart: 392.0,
      freqEnd: 196.0,
      peakGain: 0.14 * gain,
      attack: 0.01,
      filterType: 'lowpass',
      filterFreqStart: 1900,
      filterFreqEnd: 460,
    });
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0 + 0.048,
      duration: 0.4,
      freqStart: 783.99,
      freqEnd: 1174.66,
      peakGain: 0.11 * gain,
      attack: 0.01,
    });
    this.scheduleNoise(ctx, bus, {
      startTime: t0,
      duration: 0.34,
      peakGain: 0.17 * gain,
      attack: 0.006,
      filterType: 'lowpass',
      freqStart: 920,
      freqEnd: 160,
      q: 1.2,
    });
    return 0.56;
  }

  private playStarsparkChainDetonate(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Starspark passive chain detonation ("余烬星链"): bright ascending crystalline ember pop (880->1319Hz + 1319->1760Hz)
    this.scheduleTone(ctx, bus, {
      type: 'triangle',
      startTime: t0,
      duration: 0.24,
      freqStart: 880.0,
      freqEnd: 1318.51,
      peakGain: 0.17 * gain,
      attack: 0.006,
      filterType: 'lowpass',
      filterFreqStart: 3600,
      filterFreqEnd: 1800,
    });
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0 + 0.036,
      duration: 0.26,
      freqStart: 1318.51,
      freqEnd: 1760.0,
      peakGain: 0.14 * gain,
      attack: 0.006,
    });
    this.scheduleNoise(ctx, bus, {
      startTime: t0,
      duration: 0.08,
      peakGain: 0.075 * gain,
      attack: 0.003,
      filterType: 'bandpass',
      freqStart: 2200,
      freqEnd: 3800,
      q: 1.8,
    });
    return 0.32;
  }

  private playTidebreakerQ2Execute(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Tidebreaker Q2 <35% execute ("破浪斩杀"): sharp crescent slash (520->220Hz) + bright finish chime (880->1175Hz)
    this.scheduleTone(ctx, bus, {
      type: 'sawtooth',
      startTime: t0,
      duration: 0.24,
      freqStart: 520.0,
      freqEnd: 220.0,
      peakGain: 0.16 * gain,
      attack: 0.005,
      filterType: 'lowpass',
      filterFreqStart: 2800,
      filterFreqEnd: 720,
    });
    this.scheduleTone(ctx, bus, {
      type: 'triangle',
      startTime: t0 + 0.028,
      duration: 0.22,
      freqStart: 880.0,
      freqEnd: 1174.66,
      peakGain: 0.14 * gain,
      attack: 0.006,
    });
    this.scheduleNoise(ctx, bus, {
      startTime: t0,
      duration: 0.09,
      peakGain: 0.09 * gain,
      attack: 0.003,
      filterType: 'bandpass',
      freqStart: 1800,
      freqEnd: 3200,
      q: 1.8,
    });
    return 0.28;
  }

  private playTidebreakerWBurst(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Tidebreaker W expiry recoil ("饮潮反震"): heavy tidal bass surge (120->48Hz) + amber counter chime (392->587Hz)
    this.scheduleTone(ctx, bus, {
      type: 'triangle',
      startTime: t0,
      duration: 0.38,
      freqStart: 120.0,
      freqEnd: 48.0,
      peakGain: 0.23 * gain,
      attack: 0.008,
      hold: 0.05,
      filterType: 'lowpass',
      filterFreqStart: 780,
      filterFreqEnd: 200,
    });
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0 + 0.03,
      duration: 0.32,
      freqStart: 392.0,
      freqEnd: 587.33,
      peakGain: 0.13 * gain,
      attack: 0.008,
    });
    this.scheduleNoise(ctx, bus, {
      startTime: t0,
      duration: 0.24,
      peakGain: 0.14 * gain,
      attack: 0.005,
      filterType: 'lowpass',
      freqStart: 640,
      freqEnd: 150,
      q: 1.3,
    });
    return 0.42;
  }

  private playTidebreakerRCleave(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Tidebreaker R lane-wide cleave ("沧海一断"): sweeping heavy blade-wave drop (165->55Hz + 330->180Hz + 660->440Hz)
    this.scheduleTone(ctx, bus, {
      type: 'sawtooth',
      startTime: t0,
      duration: 0.52,
      freqStart: 165.0,
      freqEnd: 55.0,
      peakGain: 0.19 * gain,
      attack: 0.008,
      hold: 0.06,
      filterType: 'lowpass',
      filterFreqStart: 1600,
      filterFreqEnd: 320,
    });
    this.scheduleTone(ctx, bus, {
      type: 'triangle',
      startTime: t0 + 0.028,
      duration: 0.44,
      freqStart: 330.0,
      freqEnd: 180.0,
      peakGain: 0.15 * gain,
      attack: 0.008,
      filterType: 'lowpass',
      filterFreqStart: 2200,
      filterFreqEnd: 620,
    });
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0 + 0.056,
      duration: 0.36,
      freqStart: 660.0,
      freqEnd: 440.0,
      peakGain: 0.1 * gain,
      attack: 0.008,
    });
    this.scheduleNoise(ctx, bus, {
      startTime: t0,
      duration: 0.34,
      peakGain: 0.16 * gain,
      attack: 0.006,
      filterType: 'bandpass',
      freqStart: 1100,
      freqEnd: 280,
      q: 1.1,
    });
    return 0.56;
  }

  private playTidebreakerRShatter(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Tidebreaker R shield/shieldbearer shatter ("断潮破盾"): crisp crystalline hex crack (988->1480Hz + 1319->659Hz)
    this.scheduleTone(ctx, bus, {
      type: 'triangle',
      startTime: t0,
      duration: 0.2,
      freqStart: 987.77,
      freqEnd: 1479.98,
      peakGain: 0.16 * gain,
      attack: 0.004,
      filterType: 'lowpass',
      filterFreqStart: 4200,
      filterFreqEnd: 2000,
    });
    this.scheduleTone(ctx, bus, {
      type: 'sawtooth',
      startTime: t0 + 0.028,
      duration: 0.24,
      freqStart: 1318.51,
      freqEnd: 659.25,
      peakGain: 0.12 * gain,
      attack: 0.005,
      filterType: 'lowpass',
      filterFreqStart: 3200,
      filterFreqEnd: 920,
    });
    this.scheduleNoise(ctx, bus, {
      startTime: t0,
      duration: 0.11,
      peakGain: 0.11 * gain,
      attack: 0.002,
      filterType: 'bandpass',
      freqStart: 2800,
      freqEnd: 4800,
      q: 2.0,
    });
    return 0.28;
  }

  private playDuskbellChimeBurst(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Duskbell Passive ("余韵镇魂"): crisp bronze-jade overtone bell chime (523Hz + 1046Hz + 1442Hz)
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0,
      duration: 0.34,
      freqStart: 523.25,
      peakGain: 0.13 * gain,
      attack: 0.004,
      hold: 0.03,
    });
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0,
      duration: 0.24,
      freqStart: 1046.5,
      peakGain: 0.09 * gain,
      attack: 0.003,
    });
    this.scheduleTone(ctx, bus, {
      type: 'triangle',
      startTime: t0,
      duration: 0.16,
      freqStart: 1442.0, // inharmonic 2.756x bronze bell partial
      peakGain: 0.055 * gain,
      attack: 0.002,
      filterType: 'lowpass',
      filterFreqStart: 3200,
      filterFreqEnd: 1400,
    });
    return 0.36;
  }

  private playDuskbellQWave(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Duskbell Q ("鸣铎震波"): directional bronze gong resonance (330Hz + 660Hz + 909Hz) + mallet transient
    this.scheduleTone(ctx, bus, {
      type: 'triangle',
      startTime: t0,
      duration: 0.38,
      freqStart: 329.63,
      freqEnd: 311.13,
      peakGain: 0.15 * gain,
      attack: 0.005,
      hold: 0.04,
      filterType: 'lowpass',
      filterFreqStart: 1800,
      filterFreqEnd: 620,
    });
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0,
      duration: 0.3,
      freqStart: 659.25,
      peakGain: 0.11 * gain,
      attack: 0.004,
    });
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0,
      duration: 0.2,
      freqStart: 908.5, // 2.756x bronze partial
      peakGain: 0.065 * gain,
      attack: 0.003,
    });
    this.scheduleNoise(ctx, bus, {
      startTime: t0,
      duration: 0.07,
      peakGain: 0.085 * gain,
      attack: 0.002,
      filterType: 'bandpass',
      freqStart: 1600,
      freqEnd: 900,
      q: 2.2,
    });
    return 0.4;
  }

  private playDuskbellESilence(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Duskbell E ("定音镇魂"): sharp high-register dampening seal bell (659->587Hz + 1816Hz shimmer)
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0,
      duration: 0.42,
      freqStart: 659.25,
      freqEnd: 587.33,
      peakGain: 0.15 * gain,
      attack: 0.004,
      hold: 0.04,
    });
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0,
      duration: 0.26,
      freqStart: 1318.51,
      peakGain: 0.1 * gain,
      attack: 0.003,
    });
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0 + 0.012,
      duration: 0.19,
      freqStart: 1816.8, // crisp jade overtone
      peakGain: 0.06 * gain,
      attack: 0.002,
    });
    return 0.44;
  }

  private playDuskbellRSanctuary(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Duskbell R ("巨钟镇岳"): monumental ancient bronze temple bell toll (D3 146.8Hz + 293.7Hz + 404.6Hz + 793.5Hz)
    const partials = [
      { freq: 146.83, type: 'sine' as const, level: 0.17, dur: 1.05, delay: 0 }, // Deep hum partial (D3)
      { freq: 293.66, type: 'triangle' as const, level: 0.14, dur: 0.9, delay: 0.004 }, // Prime strike tone (D4)
      { freq: 404.6, type: 'sine' as const, level: 0.1, dur: 0.68, delay: 0.008 }, // Bronze 2.756x tierce/fifth partial
      { freq: 793.5, type: 'sine' as const, level: 0.065, dur: 0.42, delay: 0.01 }, // Shimmering bronze nominal ring
    ];
    for (let i = 0; i < partials.length; i++) {
      const p = partials[i];
      this.scheduleTone(ctx, bus, {
        type: p.type,
        startTime: t0 + p.delay,
        duration: p.dur,
        freqStart: p.freq,
        peakGain: p.level * gain,
        attack: 0.006,
        hold: 0.08,
        filterType: p.type === 'triangle' ? 'lowpass' : undefined,
        filterFreqStart: p.type === 'triangle' ? 2200 : undefined,
        filterFreqEnd: p.type === 'triangle' ? 760 : undefined,
      });
    }
    this.scheduleNoise(ctx, bus, {
      startTime: t0,
      duration: 0.09,
      peakGain: 0.1 * gain,
      attack: 0.002,
      filterType: 'bandpass',
      freqStart: 2200,
      freqEnd: 780,
      q: 1.8,
    });
    return 1.08;
  }

  private playWayweaverQBind(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Wayweaver Q ("经纬缚阵"): crystalline plucked jade fifths lock (A4 440Hz + E5 659Hz + A5 880Hz)
    const freqs = [440, 659.25, 880];
    for (let i = 0; i < freqs.length; i++) {
      this.scheduleTone(ctx, bus, {
        type: i === 0 ? 'triangle' : 'sine',
        startTime: t0 + i * 0.024,
        duration: 0.28 - i * 0.03,
        freqStart: freqs[i],
        peakGain: (0.14 - i * 0.025) * gain,
        attack: 0.004,
        hold: 0.02,
      });
    }
    return 0.34;
  }

  private playWayweaverWBanner(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Wayweaver W ("巡路策旗"): resonant banner plant + ascending celadon fifth (G4 392Hz -> D5 587Hz)
    this.scheduleTone(ctx, bus, {
      type: 'triangle',
      startTime: t0,
      duration: 0.34,
      freqStart: 392,
      freqEnd: 587.33,
      peakGain: 0.14 * gain,
      attack: 0.006,
      hold: 0.04,
    });
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0 + 0.04,
      duration: 0.38,
      freqStart: 783.99,
      peakGain: 0.095 * gain,
      attack: 0.008,
      hold: 0.05,
    });
    return 0.44;
  }

  private playWayweaverEPull(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Wayweaver E ("折纬牵引"): inward sweeping meridian pull (620->330Hz + shimmer overtone)
    this.scheduleTone(ctx, bus, {
      type: 'triangle',
      startTime: t0,
      duration: 0.28,
      freqStart: 620,
      freqEnd: 330,
      peakGain: 0.14 * gain,
      attack: 0.005,
      hold: 0.03,
    });
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0 + 0.02,
      duration: 0.24,
      freqStart: 1240,
      freqEnd: 660,
      peakGain: 0.08 * gain,
      attack: 0.005,
    });
    return 0.32;
  }

  private playWayweaverRArray(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Wayweaver R ("天枢驰援阵"): grand celestial astrolabe chord (D4 + A4 + E5 + A5)
    const notes = [
      { freq: 293.66, delay: 0, dur: 0.82, level: 0.15 },
      { freq: 440.0, delay: 0.04, dur: 0.76, level: 0.13 },
      { freq: 659.25, delay: 0.085, dur: 0.68, level: 0.11 },
      { freq: 880.0, delay: 0.13, dur: 0.56, level: 0.085 },
    ];
    for (let i = 0; i < notes.length; i++) {
      const n = notes[i];
      this.scheduleTone(ctx, bus, {
        type: i < 2 ? 'triangle' : 'sine',
        startTime: t0 + n.delay,
        duration: n.dur,
        freqStart: n.freq,
        peakGain: n.level * gain,
        attack: 0.008,
        hold: 0.09,
      });
    }
    return 0.88;
  }

  private playNightswallowQDouble(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Nightswallow Q ("双燕穿云"): crisp twin-blade ice-steel cross-slice (880->1320Hz + 1175->1760Hz)
    this.scheduleTone(ctx, bus, {
      type: 'triangle',
      startTime: t0,
      duration: 0.14,
      freqStart: 880,
      freqEnd: 1320,
      peakGain: 0.13 * gain,
      attack: 0.004,
      filterType: 'highpass',
      filterFreqStart: 620,
    });
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0 + 0.045,
      duration: 0.16,
      freqStart: 1174.66,
      freqEnd: 1760,
      peakGain: 0.12 * gain,
      attack: 0.004,
    });
    return 0.24;
  }

  private playNightswallowWReset(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Nightswallow W Reset ("衔羽刷新"): ascending crystalline feather-flick triad (C6 + G6 + C7)
    const notes = [
      { freq: 1046.5, delay: 0, dur: 0.18, level: 0.12 },
      { freq: 1567.98, delay: 0.045, dur: 0.22, level: 0.11 },
      { freq: 2093.0, delay: 0.09, dur: 0.24, level: 0.085 },
    ];
    for (let i = 0; i < notes.length; i++) {
      const n = notes[i];
      this.scheduleTone(ctx, bus, {
        type: 'sine',
        startTime: t0 + n.delay,
        duration: n.dur,
        freqStart: n.freq,
        peakGain: n.level * gain,
        attack: 0.004,
      });
    }
    return 0.34;
  }

  private playNightswallowEVeil(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Nightswallow E ("暗羽幕"): hushed cold wind-feather veil sweep + dampening silence tick
    this.scheduleTone(ctx, bus, {
      type: 'triangle',
      startTime: t0,
      duration: 0.32,
      freqStart: 660,
      freqEnd: 310,
      peakGain: 0.12 * gain,
      attack: 0.012,
      filterType: 'bandpass',
      filterFreqStart: 920,
      filterFreqEnd: 420,
    });
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0 + 0.035,
      duration: 0.22,
      freqStart: 1396.91,
      freqEnd: 987.77,
      peakGain: 0.095 * gain,
      attack: 0.005,
    });
    return 0.36;
  }

  private playNightswallowRExecute(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Nightswallow R ("孤燕绝影"): shadow-snap sub drop + gleaming cold-steel assassination draw
    this.scheduleTone(ctx, bus, {
      type: 'sawtooth',
      startTime: t0,
      duration: 0.36,
      freqStart: 196,
      freqEnd: 65.41,
      peakGain: 0.16 * gain,
      attack: 0.005,
      filterType: 'lowpass',
      filterFreqStart: 780,
      filterFreqEnd: 180,
    });
    this.scheduleTone(ctx, bus, {
      type: 'triangle',
      startTime: t0 + 0.03,
      duration: 0.32,
      freqStart: 1479.98,
      freqEnd: 2217.46,
      peakGain: 0.12 * gain,
      attack: 0.004,
    });
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0 + 0.075,
      duration: 0.36,
      freqStart: 2959.96,
      freqEnd: 2637.02,
      peakGain: 0.08 * gain,
      attack: 0.005,
    });
    return 0.48;
  }

  private playAltarAllyCaptured(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Astral Altar Ally Resonance ("星坛共鸣"): bright ascending Lydian triad + chime (D4 + A4 + F#5 + D6)
    const notes = [
      { freq: 293.66, delay: 0, dur: 0.72, level: 0.14 },
      { freq: 440.0, delay: 0.055, dur: 0.68, level: 0.13 },
      { freq: 739.99, delay: 0.11, dur: 0.62, level: 0.11 },
      { freq: 1174.66, delay: 0.16, dur: 0.48, level: 0.085 },
    ];
    for (let i = 0; i < notes.length; i++) {
      const n = notes[i];
      this.scheduleTone(ctx, bus, {
        type: i < 2 ? 'triangle' : 'sine',
        startTime: t0 + n.delay,
        duration: n.dur,
        freqStart: n.freq,
        peakGain: n.level * gain,
        attack: 0.01,
        hold: 0.08,
      });
    }
    return 0.78;
  }

  private playAltarEnemyCaptured(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Astral Altar Enemy Night-Surge ("夜潮蚀坛"): low ominous descending rift horn (164.8->123.5Hz + tritone)
    this.scheduleTone(ctx, bus, {
      type: 'sawtooth',
      startTime: t0,
      duration: 0.68,
      freqStart: 164.81,
      freqEnd: 123.47,
      peakGain: 0.14 * gain,
      attack: 0.014,
      hold: 0.12,
      filterType: 'lowpass',
      filterFreqStart: 880,
      filterFreqEnd: 260,
    });
    this.scheduleTone(ctx, bus, {
      type: 'triangle',
      startTime: t0 + 0.03,
      duration: 0.62,
      freqStart: 233.08,
      freqEnd: 174.61,
      peakGain: 0.12 * gain,
      attack: 0.012,
      filterType: 'lowpass',
      filterFreqStart: 1200,
      filterFreqEnd: 420,
    });
    return 0.72;
  }

  private playAltarSkylance(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Map-2 Astral Altar Sky-Lance ("星坛天矛"): crisp celestial star-lightning bolt piercing downward
    this.scheduleTone(ctx, bus, {
      type: 'triangle',
      startTime: t0,
      duration: 0.24,
      freqStart: 1975.53,
      freqEnd: 440.0,
      peakGain: 0.14 * gain,
      attack: 0.003,
      filterType: 'lowpass',
      filterFreqStart: 3400,
      filterFreqEnd: 960,
    });
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0 + 0.045,
      duration: 0.34,
      freqStart: 1318.51,
      freqEnd: 880.0,
      peakGain: 0.11 * gain,
      attack: 0.004,
      hold: 0.03,
    });
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0 + 0.035,
      duration: 0.24,
      freqStart: 155.0,
      freqEnd: 58.0,
      peakGain: 0.16 * gain,
      attack: 0.004,
    });
    this.scheduleNoise(ctx, bus, {
      startTime: t0,
      duration: 0.15,
      peakGain: 0.1 * gain,
      attack: 0.002,
      filterType: 'bandpass',
      freqStart: 3000,
      freqEnd: 1100,
      q: 2.0,
    });
    return 0.42;
  }

  private playEnemyChannelAlert(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // High-threat enemy channel warning ("蚀塔咏唱" / "唤潮裂隙"): dark ominous tritone double-pulse
    this.scheduleTone(ctx, bus, {
      type: 'sawtooth',
      startTime: t0,
      duration: 0.22,
      freqStart: 138.59,
      freqEnd: 130.81,
      peakGain: 0.14 * gain,
      attack: 0.012,
      hold: 0.04,
      filterType: 'lowpass',
      filterFreqStart: 680,
      filterFreqEnd: 280,
      filterQ: 2.0,
    });
    this.scheduleTone(ctx, bus, {
      type: 'sawtooth',
      startTime: t0 + 0.2,
      duration: 0.28,
      freqStart: 196.0,
      freqEnd: 185.0,
      peakGain: 0.13 * gain,
      attack: 0.012,
      hold: 0.05,
      filterType: 'lowpass',
      filterFreqStart: 920,
      filterFreqEnd: 340,
      filterQ: 2.2,
    });
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0,
      duration: 0.46,
      freqStart: 92.5,
      freqEnd: 73.42,
      peakGain: 0.14 * gain,
      attack: 0.016,
      hold: 0.12,
    });
    this.scheduleNoise(ctx, bus, {
      startTime: t0 + 0.02,
      duration: 0.36,
      peakGain: 0.055 * gain,
      attack: 0.02,
      filterType: 'bandpass',
      freqStart: 520,
      freqEnd: 880,
      q: 2.4,
    });
    return 0.5;
  }

  private playEnemyChannelInterrupt(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Tactical interrupt payoff ("蚀塔打断" / "唤潮打断"): crisp snapped-string & crystal-shatter pop
    this.scheduleTone(ctx, bus, {
      type: 'triangle',
      startTime: t0,
      duration: 0.14,
      freqStart: 1567.98,
      freqEnd: 587.33,
      peakGain: 0.17 * gain,
      attack: 0.003,
      filterType: 'highpass',
      filterFreqStart: 420,
    });
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0 + 0.018,
      duration: 0.22,
      freqStart: 1760.0,
      freqEnd: 2349.32,
      peakGain: 0.14 * gain,
      attack: 0.003,
    });
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0 + 0.055,
      duration: 0.24,
      freqStart: 1174.66,
      peakGain: 0.11 * gain,
      attack: 0.004,
      hold: 0.02,
    });
    this.scheduleNoise(ctx, bus, {
      startTime: t0,
      duration: 0.085,
      peakGain: 0.11 * gain,
      attack: 0.002,
      filterType: 'bandpass',
      freqStart: 2600,
      freqEnd: 3400,
      q: 2.6,
    });
    return 0.32;
  }

  private playBossDangerTelegraph(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Boss & Beast danger-red heavy telegraph: deep charging sub-swell + rising metallic harmonic hum
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0,
      duration: 0.42,
      freqStart: 62.0,
      freqEnd: 98.0,
      peakGain: 0.22 * gain,
      attack: 0.075,
      hold: 0.1,
    });
    this.scheduleTone(ctx, bus, {
      type: 'sawtooth',
      startTime: t0,
      duration: 0.38,
      freqStart: 123.47,
      freqEnd: 116.54,
      peakGain: 0.14 * gain,
      attack: 0.045,
      hold: 0.09,
      filterType: 'lowpass',
      filterFreqStart: 320,
      filterFreqEnd: 780,
      filterQ: 2.4,
    });
    this.scheduleTone(ctx, bus, {
      type: 'sawtooth',
      startTime: t0 + 0.025,
      duration: 0.36,
      freqStart: 466.16,
      freqEnd: 523.25,
      peakGain: 0.095 * gain,
      attack: 0.055,
      hold: 0.08,
      filterType: 'bandpass',
      filterFreqStart: 560,
      filterFreqEnd: 1120,
      filterQ: 2.2,
    });
    this.scheduleNoise(ctx, bus, {
      startTime: t0 + 0.01,
      duration: 0.26,
      peakGain: 0.085 * gain,
      attack: 0.02,
      filterType: 'bandpass',
      freqStart: 420,
      freqEnd: 1250,
      q: 1.8,
    });
    return 0.45;
  }

  private playBossCrownShatter(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Eclipse Sovereign Crown Shatter ("冠冕碎裂"): resonant crystal shatter + radiant golden D-major execute burst
    this.scheduleTone(ctx, bus, {
      type: 'sawtooth',
      startTime: t0,
      duration: 0.56,
      freqStart: 146.83,
      freqEnd: 73.42,
      peakGain: 0.18 * gain,
      attack: 0.006,
      hold: 0.06,
      filterType: 'lowpass',
      filterFreqStart: 1500,
      filterFreqEnd: 320,
      filterQ: 1.4,
    });
    this.scheduleTone(ctx, bus, {
      type: 'triangle',
      startTime: t0 + 0.02,
      duration: 0.66,
      freqStart: 587.33,
      peakGain: 0.16 * gain,
      attack: 0.006,
      hold: 0.1,
      filterType: 'lowpass',
      filterFreqStart: 3200,
      filterFreqEnd: 1400,
    });
    this.scheduleTone(ctx, bus, {
      type: 'triangle',
      startTime: t0 + 0.045,
      duration: 0.64,
      freqStart: 739.99,
      peakGain: 0.14 * gain,
      attack: 0.006,
      hold: 0.1,
    });
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0 + 0.07,
      duration: 0.58,
      freqStart: 1174.66,
      freqEnd: 1760.0,
      peakGain: 0.13 * gain,
      attack: 0.004,
      hold: 0.08,
    });
    this.scheduleNoise(ctx, bus, {
      startTime: t0,
      duration: 0.24,
      peakGain: 0.14 * gain,
      attack: 0.003,
      filterType: 'bandpass',
      freqStart: 3200,
      freqEnd: 1400,
      q: 1.8,
    });
    return 0.72;
  }

  private playPrepCountdown(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
    pitch: number,
  ): number {
    // Crisp restrained 2-voice astral timepiece / woodblock tick (triangle body + octave sine overtone)
    this.scheduleTone(ctx, bus, {
      type: 'triangle',
      startTime: t0,
      duration: 0.095,
      freqStart: 880.0 * pitch,
      freqEnd: 792.0 * pitch,
      peakGain: 0.14 * gain,
      attack: 0.003,
      filterType: 'lowpass',
      filterFreqStart: 2600,
      filterFreqEnd: 1050,
      filterQ: 1.4,
    });
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0 + 0.004,
      duration: 0.115,
      freqStart: 1760.0 * pitch,
      peakGain: 0.075 * gain,
      attack: 0.003,
    });
    return 0.13;
  }

  private playUltReady(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Soft luminous 3-voice astral star-chime ascending fifth (warm E4 bed + E5 -> B5)
    this.scheduleTone(ctx, bus, {
      type: 'triangle',
      startTime: t0,
      duration: 0.28,
      freqStart: 329.63,
      peakGain: 0.085 * gain,
      attack: 0.012,
      filterType: 'lowpass',
      filterFreqStart: 1500,
      filterFreqEnd: 680,
    });
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0 + 0.01,
      duration: 0.24,
      freqStart: 659.25,
      peakGain: 0.115 * gain,
      attack: 0.008,
    });
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0 + 0.085,
      duration: 0.265,
      freqStart: 987.77,
      peakGain: 0.125 * gain,
      attack: 0.008,
    });
    return 0.36;
  }

  private playTowerCritical(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Urgent ascending fifth double-strike bronze tower bell (C5 ~523Hz -> G5 ~784Hz + G6 overtone, 3 voices, < 8kHz)
    this.scheduleTone(ctx, bus, {
      type: 'triangle',
      startTime: t0,
      duration: 0.15,
      freqStart: 523.25,
      freqEnd: 516.0,
      peakGain: 0.18 * gain,
      attack: 0.004,
      filterType: 'lowpass',
      filterFreqStart: 2200,
      filterFreqEnd: 860,
      filterQ: 1.5,
    });
    this.scheduleTone(ctx, bus, {
      type: 'triangle',
      startTime: t0 + 0.11,
      duration: 0.22,
      freqStart: 783.99,
      freqEnd: 772.0,
      peakGain: 0.2 * gain,
      attack: 0.004,
      filterType: 'lowpass',
      filterFreqStart: 2600,
      filterFreqEnd: 940,
      filterQ: 1.6,
    });
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0 + 0.112,
      duration: 0.19,
      freqStart: 1567.98,
      peakGain: 0.075 * gain,
      attack: 0.004,
    });
    return 0.35;
  }

  private playAltarContested(
    ctx: AudioContext,
    bus: GainNode,
    t0: number,
    gain: number,
  ): number {
    // Crisp 2-voice jade-bronze blade-clash fifth (F5->E5 + C6->B5, < 8kHz) signaling contested Astral Altar deadlock
    this.scheduleTone(ctx, bus, {
      type: 'triangle',
      startTime: t0,
      duration: 0.17,
      freqStart: 698.46,
      freqEnd: 659.25,
      peakGain: 0.16 * gain,
      attack: 0.003,
      filterType: 'lowpass',
      filterFreqStart: 2800,
      filterFreqEnd: 1200,
      filterQ: 1.6,
    });
    this.scheduleTone(ctx, bus, {
      type: 'sine',
      startTime: t0 + 0.025,
      duration: 0.21,
      freqStart: 1046.5,
      freqEnd: 987.77,
      peakGain: 0.125 * gain,
      attack: 0.003,
    });
    return 0.26;
  }
}

const activeHeroZoneIdsScratch = new Set<EntityId>();

/**
 * Inspects active SimWorld zones for unseen hero climax markers across all 8 original heroes,
 * Map-2 Astral Altar capture/sky-lance zones, and high-threat enemy channel / interrupt /
 * Boss & Beast danger telegraph / Eclipse Sovereign crown-shatter zones; plays rate-limited
 * bespoke Web Audio cues in descending priority order, prunes expired zone IDs, and returns
 * the caster hero ID (populating `suppressedUltimateHeroIds`) when a bespoke R-cast cue plays
 * so BattleScene suppresses generic `skill_r` without harmonic clash.
 */
export function syncHeroZoneAudio(
  zones: readonly ZoneEffectState[],
  tick: number,
  seenZoneIds: Set<EntityId>,
  engine: Partial<Pick<SoundEngine, 'triggerAlertCue'>> | null | undefined,
  suppressedUltimateHeroIds?: Set<EntityId>,
): EntityId | null {
  let sanctuaryCastHeroId: EntityId | null = null;
  let hasDeflect = false;
  let hasClutchSave = false;
  let hasBloom = false;
  let hasIronwallQRefund = false;
  let hasIronwallRockWave = false;
  let ironwallRCastHeroId: EntityId | null = null;
  let hasIronwallRTremor = false;
  let hasIronwallRDetonate = false;
  let hasWindplumePierce = false;
  let hasWindplumeSnipe = false;
  let starsparkRTelegraphHeroId: EntityId | null = null;
  let hasStarsparkMinorTelegraph = false;
  let hasStarsparkRImpact = false;
  let hasStarsparkChain = false;
  let hasTidebreakerQ2Execute = false;
  let hasTidebreakerWBurst = false;
  let tidebreakerRCleaveHeroId: EntityId | null = null;
  let hasTidebreakerRShatter = false;
  let hasDuskbellChimeBurst = false;
  let hasDuskbellQWave = false;
  let hasDuskbellESilence = false;
  let duskbellRSanctuaryHeroId: EntityId | null = null;
  let hasWayweaverQBind = false;
  let hasWayweaverWBanner = false;
  let hasWayweaverEPull = false;
  let wayweaverRArrayHeroId: EntityId | null = null;
  let hasNightswallowQDouble = false;
  let hasNightswallowWReset = false;
  let hasNightswallowEVeil = false;
  let nightswallowRExecuteHeroId: EntityId | null = null;
  let hasAltarAllyCaptured = false;
  let hasAltarEnemyCaptured = false;
  let hasAltarSkylance = false;
  let hasEnemyChannelAlert = false;
  let hasEnemyChannelInterrupt = false;
  let hasBossDangerTelegraph = false;
  let hasBossCrownShatter = false;

  const hadSeenZones = seenZoneIds.size > 0;
  if (hadSeenZones) {
    activeHeroZoneIdsScratch.clear();
  }

  try {
    for (let i = 0; i < zones.length; i++) {
      const zone = zones[i];
      if (!(zone.remainingTicks > 0)) {
        continue;
      }
      if (hadSeenZones) {
        activeHeroZoneIdsScratch.add(zone.id);
      }
      if (seenZoneIds.has(zone.id)) {
        continue;
      }
      switch (zone.label) {
      case '长明庇护':
        seenZoneIds.add(zone.id);
        if (sanctuaryCastHeroId === null) sanctuaryCastHeroId = zone.sourceId;
        break;
      case '长明抵挡':
        seenZoneIds.add(zone.id);
        hasDeflect = true;
        break;
      case '绝境救下':
        seenZoneIds.add(zone.id);
        hasClutchSave = true;
        break;
      case '长明绽放':
        seenZoneIds.add(zone.id);
        hasBloom = true;
        break;
      case '裂垣返冷':
        seenZoneIds.add(zone.id);
        hasIronwallQRefund = true;
        break;
      case '磐岩承压':
        seenZoneIds.add(zone.id);
        hasIronwallRockWave = true;
        break;
      case '千钧封岳':
        seenZoneIds.add(zone.id);
        if (ironwallRCastHeroId === null) ironwallRCastHeroId = zone.sourceId;
        break;
      case '千钧震波':
        seenZoneIds.add(zone.id);
        hasIronwallRTremor = true;
        break;
      case '千钧引爆':
        seenZoneIds.add(zone.id);
        hasIronwallRDetonate = true;
        break;
      case '贯风穿刺':
        seenZoneIds.add(zone.id);
        hasWindplumePierce = true;
        break;
      case '长风远狙':
        seenZoneIds.add(zone.id);
        hasWindplumeSnipe = true;
        break;
      case '陨星预警':
        seenZoneIds.add(zone.id);
        if (starsparkRTelegraphHeroId === null) starsparkRTelegraphHeroId = zone.sourceId;
        break;
      case '小星陨预警':
        seenZoneIds.add(zone.id);
        hasStarsparkMinorTelegraph = true;
        break;
      case '陨星焦坑':
        seenZoneIds.add(zone.id);
        hasStarsparkRImpact = true;
        break;
      case '余烬星链':
        seenZoneIds.add(zone.id);
        hasStarsparkChain = true;
        break;
      case '破浪斩杀':
        seenZoneIds.add(zone.id);
        hasTidebreakerQ2Execute = true;
        break;
      case '饮潮反震':
        seenZoneIds.add(zone.id);
        hasTidebreakerWBurst = true;
        break;
      case '沧海一断':
        seenZoneIds.add(zone.id);
        if (tidebreakerRCleaveHeroId === null) tidebreakerRCleaveHeroId = zone.sourceId;
        break;
      case '断潮破盾':
        seenZoneIds.add(zone.id);
        hasTidebreakerRShatter = true;
        break;
      case '余韵镇魂':
        seenZoneIds.add(zone.id);
        hasDuskbellChimeBurst = true;
        break;
      case '鸣铎震波':
        seenZoneIds.add(zone.id);
        hasDuskbellQWave = true;
        break;
      case '定音镇魂':
        seenZoneIds.add(zone.id);
        hasDuskbellESilence = true;
        break;
      case '巨钟镇岳':
        seenZoneIds.add(zone.id);
        if (duskbellRSanctuaryHeroId === null) duskbellRSanctuaryHeroId = zone.sourceId;
        break;
      case '经纬缚阵':
      case '缚阵驰援':
        seenZoneIds.add(zone.id);
        hasWayweaverQBind = true;
        break;
      case '巡路策旗':
        seenZoneIds.add(zone.id);
        hasWayweaverWBanner = true;
        break;
      case '折纬牵引':
        seenZoneIds.add(zone.id);
        hasWayweaverEPull = true;
        break;
      case '天枢落阵':
      case '归枢余震':
        seenZoneIds.add(zone.id);
        if (wayweaverRArrayHeroId === null) wayweaverRArrayHeroId = zone.sourceId;
        break;
      case '双燕穿云':
        seenZoneIds.add(zone.id);
        hasNightswallowQDouble = true;
        break;
      case '衔羽刷新':
        seenZoneIds.add(zone.id);
        hasNightswallowWReset = true;
        break;
      case '暗羽幕':
        seenZoneIds.add(zone.id);
        hasNightswallowEVeil = true;
        break;
      case '孤燕绝影':
      case '绝影溅射':
        seenZoneIds.add(zone.id);
        if (nightswallowRExecuteHeroId === null) nightswallowRExecuteHeroId = zone.sourceId;
        break;
      case '星坛共鸣':
        seenZoneIds.add(zone.id);
        hasAltarAllyCaptured = true;
        break;
      case '夜潮蚀坛':
        seenZoneIds.add(zone.id);
        hasAltarEnemyCaptured = true;
        break;
      case '星坛天矛':
        seenZoneIds.add(zone.id);
        hasAltarSkylance = true;
        break;
      case '蚀塔咏唱':
      case '唤潮裂隙':
        seenZoneIds.add(zone.id);
        hasEnemyChannelAlert = true;
        break;
      case '蚀塔打断':
      case '唤潮打断':
        seenZoneIds.add(zone.id);
        hasEnemyChannelInterrupt = true;
        break;
      case '破垣重捶':
      case '甲壳反震':
      case '黯烬爆发':
      case '蚀月天陨':
      case '星角裂震':
      case '古苔重拍':
      case '夜星震翼':
      case '星渊吐息':
        seenZoneIds.add(zone.id);
        hasBossDangerTelegraph = true;
        break;
      case '冠冕碎裂':
        seenZoneIds.add(zone.id);
        hasBossCrownShatter = true;
        break;
      }
    }

    if (hadSeenZones) {
      if (activeHeroZoneIdsScratch.size === 0) {
        seenZoneIds.clear();
      } else {
        for (const id of seenZoneIds) {
          if (!activeHeroZoneIdsScratch.has(id)) {
            seenZoneIds.delete(id);
          }
        }
      }
    }
  } finally {
    if (hadSeenZones) {
      activeHeroZoneIdsScratch.clear();
    }
  }

  if (typeof engine?.triggerAlertCue !== 'function') {
    return null;
  }

  if (hasBossCrownShatter) {
    engine.triggerAlertCue('boss_crown_shatter', tick);
  }
  if (hasClutchSave) {
    engine.triggerAlertCue('sanctuary_clutch_save', tick);
  }
  if (hasIronwallRDetonate) {
    engine.triggerAlertCue('ironwall_r_detonate', tick);
  }
  if (hasStarsparkRImpact) {
    engine.triggerAlertCue('starspark_r_impact', tick);
  }
  let playedUltimateHeroId: EntityId | null = null;
  if (sanctuaryCastHeroId !== null && engine.triggerAlertCue('sanctuary_cast', tick)) {
    playedUltimateHeroId = sanctuaryCastHeroId;
    suppressedUltimateHeroIds?.add(sanctuaryCastHeroId);
  }
  if (ironwallRCastHeroId !== null && engine.triggerAlertCue('ironwall_r_cast', tick)) {
    playedUltimateHeroId = playedUltimateHeroId ?? ironwallRCastHeroId;
    suppressedUltimateHeroIds?.add(ironwallRCastHeroId);
  }
  if (starsparkRTelegraphHeroId !== null) {
    if (engine.triggerAlertCue('starspark_r_telegraph', tick)) {
      playedUltimateHeroId = playedUltimateHeroId ?? starsparkRTelegraphHeroId;
      suppressedUltimateHeroIds?.add(starsparkRTelegraphHeroId);
    }
  } else if (hasStarsparkMinorTelegraph) {
    engine.triggerAlertCue('starspark_r_telegraph', tick);
  }
  if (
    tidebreakerRCleaveHeroId !== null &&
    engine.triggerAlertCue('tidebreaker_r_cleave', tick)
  ) {
    playedUltimateHeroId = playedUltimateHeroId ?? tidebreakerRCleaveHeroId;
    suppressedUltimateHeroIds?.add(tidebreakerRCleaveHeroId);
  }
  if (
    duskbellRSanctuaryHeroId !== null &&
    engine.triggerAlertCue('duskbell_r_sanctuary', tick)
  ) {
    playedUltimateHeroId = playedUltimateHeroId ?? duskbellRSanctuaryHeroId;
    suppressedUltimateHeroIds?.add(duskbellRSanctuaryHeroId);
  }
  if (
    wayweaverRArrayHeroId !== null &&
    engine.triggerAlertCue('wayweaver_r_array', tick)
  ) {
    playedUltimateHeroId = playedUltimateHeroId ?? wayweaverRArrayHeroId;
    suppressedUltimateHeroIds?.add(wayweaverRArrayHeroId);
  }
  if (
    nightswallowRExecuteHeroId !== null &&
    engine.triggerAlertCue('nightswallow_r_execute', tick)
  ) {
    playedUltimateHeroId = playedUltimateHeroId ?? nightswallowRExecuteHeroId;
    suppressedUltimateHeroIds?.add(nightswallowRExecuteHeroId);
  }
  if (hasAltarAllyCaptured) {
    engine.triggerAlertCue('altar_ally_captured', tick);
  }
  if (hasAltarEnemyCaptured) {
    engine.triggerAlertCue('altar_enemy_captured', tick);
  }
  if (hasTidebreakerRShatter) {
    engine.triggerAlertCue('tidebreaker_r_shatter', tick);
  }
  if (hasEnemyChannelInterrupt) {
    engine.triggerAlertCue('enemy_channel_interrupt', tick);
  }
  if (hasBossDangerTelegraph) {
    engine.triggerAlertCue('boss_danger_telegraph', tick);
  }
  if (hasTidebreakerWBurst) {
    engine.triggerAlertCue('tidebreaker_w_burst', tick);
  }
  if (hasBloom) {
    engine.triggerAlertCue('sanctuary_bloom', tick);
  }
  if (hasDuskbellESilence) {
    engine.triggerAlertCue('duskbell_e_silence', tick);
  }
  if (hasTidebreakerQ2Execute) {
    engine.triggerAlertCue('tidebreaker_q2_execute', tick);
  }
  if (hasWindplumeSnipe) {
    engine.triggerAlertCue('windplume_r_snipe', tick);
  }
  if (hasWayweaverEPull) {
    engine.triggerAlertCue('wayweaver_e_pull', tick);
  }
  if (hasNightswallowWReset) {
    engine.triggerAlertCue('nightswallow_w_reset', tick);
  }
  if (hasNightswallowEVeil) {
    engine.triggerAlertCue('nightswallow_e_veil', tick);
  }
  if (hasEnemyChannelAlert) {
    engine.triggerAlertCue('enemy_channel_alert', tick);
  }
  if (hasDuskbellQWave) {
    engine.triggerAlertCue('duskbell_q_wave', tick);
  }
  if (hasWayweaverQBind) {
    engine.triggerAlertCue('wayweaver_q_bind', tick);
  }
  if (hasStarsparkChain) {
    engine.triggerAlertCue('starspark_chain_detonate', tick);
  }
  if (hasWayweaverWBanner) {
    engine.triggerAlertCue('wayweaver_w_banner', tick);
  }
  if (hasNightswallowQDouble) {
    engine.triggerAlertCue('nightswallow_q_double', tick);
  }
  if (hasIronwallQRefund) {
    engine.triggerAlertCue('ironwall_q_refund', tick);
  }
  if (hasDuskbellChimeBurst) {
    engine.triggerAlertCue('duskbell_chime_burst', tick);
  }
  if (hasIronwallRockWave) {
    engine.triggerAlertCue('ironwall_rock_wave', tick);
  }
  if (hasWindplumePierce) {
    engine.triggerAlertCue('windplume_pierce_shot', tick);
  }
  if (hasAltarSkylance) {
    engine.triggerAlertCue('altar_skylance', tick);
  }
  if (hasDeflect) {
    engine.triggerAlertCue('sanctuary_deflect', tick);
  }
  if (hasIronwallRTremor) {
    engine.triggerAlertCue('ironwall_r_tremor', tick);
  }

  return playedUltimateHeroId;
}

/** Backwards-compatible alias for Lanternkeeper sanctuary zone audio sync. */
export function syncSanctuaryZoneAudio(
  zones: readonly ZoneEffectState[],
  tick: number,
  seenZoneIds: Set<EntityId>,
  engine: Partial<Pick<SoundEngine, 'triggerAlertCue'>> | null | undefined,
): EntityId | null {
  return syncHeroZoneAudio(zones, tick, seenZoneIds, engine);
}

/**
 * Triggers truth-driven battlefield milestone & emergency audio cues from live SimWorld snapshots:
 * - `boss_spawned`: once per newly spawned Milestone Boss entity (W5/10/15/20; never false-triggers on M0)
 * - `beast_awakened`: once per newly awakened Woodland Night Beast entity (W6/12/18)
 * - `beacon_under_attack`: rate-limited bronze emergency bell on direct enemy hits to the Beacon
 */
export function syncBattleMilestoneAudio(
  view: Pick<SimWorldView, 'units' | 'beaconId' | 'phase' | 'tick'>,
  events: readonly SimEvent[],
  announcedBossIds: Set<EntityId>,
  announcedBeastIds: Set<EntityId>,
  engine: Partial<Pick<SoundEngine, 'triggerAlertCue'>> | null | undefined,
): void {
  if (typeof engine?.triggerAlertCue !== 'function') {
    return;
  }
  let sawNewBoss = false;
  let sawNewBeast = false;
  for (let i = 0; i < view.units.length; i++) {
    const u = view.units[i];
    if (!u.alive) continue;
    if (u.kind === 'boss' && !announcedBossIds.has(u.id)) {
      announcedBossIds.add(u.id);
      sawNewBoss = true;
    } else if (u.kind === 'beast' && !announcedBeastIds.has(u.id)) {
      announcedBeastIds.add(u.id);
      sawNewBeast = true;
    }
  }
  if (sawNewBoss) {
    engine.triggerAlertCue('boss_spawned', view.tick);
  }
  if (sawNewBeast) {
    engine.triggerAlertCue('beast_awakened', view.tick);
  }
  if (view.phase === 'wave') {
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (ev.type === 'damage' && ev.targetId === view.beaconId && ev.amount > 0) {
        engine.triggerAlertCue('beacon_under_attack', ev.tick);
        break;
      }
    }
  }
}
