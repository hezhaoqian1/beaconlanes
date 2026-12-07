import { getHeroBuildPaths, getHeroDefinition } from '../data/heroes';
import { getItemDefinition } from '../data/items';
import type { HeroId } from '../data/types';
import {
  SIM_DT,
  SIM_TICK_RATE,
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
  computeClampedCorridorGeom,
} from './windplumeSandboxGeom';
import {
  DUSKBELL_E_PULL_DISTANCE,
  DUSKBELL_E_RADIUS,
  DUSKBELL_Q_RANGE,
  DUSKBELL_R_ALLY_DR,
  DUSKBELL_R_DURATION_TICKS,
  DUSKBELL_R_RADIUS,
  DUSKBELL_R_ZONE_SLOW,
  DUSKBELL_W_DAMAGE_REDUCTION,
  DUSKBELL_W_ENEMY_SLOW_RADIUS,
  DUSKBELL_W_RADIUS,
  DUSKBELL_W_TOWER_SHIELD_RATIO,
  IRONWALL_Q_DASH_DISTANCE,
  IRONWALL_Q_END_RADIUS,
  IRONWALL_Q_HALF_WIDTH,
  LANTERNKEEPER_E_HALF_WIDTH,
  LANTERNKEEPER_Q_RADIUS,
  LANTERNKEEPER_Q_RANGE,
  LANTERNKEEPER_R_TOWER_RADIUS,
  LANTERNKEEPER_W_RANGE,
  NIGHTSWALLOW_E_RADIUS,
  NIGHTSWALLOW_Q_CONVERGE_RADIUS,
  NIGHTSWALLOW_Q_RANGE,
  NIGHTSWALLOW_Q_SECONDARY_CONVERGE_MULT,
  NIGHTSWALLOW_R_AIM_PICK_RADIUS,
  NIGHTSWALLOW_R_RANGE,
  NIGHTSWALLOW_R_SPLASH_RADIUS,
  NIGHTSWALLOW_W_BACKSTAB_DOT_THRESHOLD,
  NIGHTSWALLOW_W_RANGE,
  NIGHTSWALLOW_W_STRIKE_RADIUS,
  STARSPARK_CHAIN_DETONATE_RADIUS,
  STARSPARK_Q_BASE_RADIUS,
  STARSPARK_Q_EXPANDED_RADIUS,
  STARSPARK_Q_RANGE,
  STARSPARK_R_CRATER_DURATION_TICKS,
  STARSPARK_R_STUN_TICKS,
  STARSPARK_W_DURATION_TICKS,
  TIDEBREAKER_Q_CAPSULE_HALF_WIDTH,
  TIDEBREAKER_Q_DASH_DISTANCE,
  TIDEBREAKER_Q_END_RADIUS,
  TIDEBREAKER_R_HALF_WIDTH,
  TIDEBREAKER_R_RANGE,
  WAYWEAVER_E_PULL_MAX_DISTANCE,
  WAYWEAVER_E_RANGE,
  WAYWEAVER_E_SELF_HASTE,
  WAYWEAVER_Q_RADIUS,
  WAYWEAVER_Q_RANGE,
  WAYWEAVER_R_ALLY_AS_BY_RANK,
  WAYWEAVER_R_DURATION_TICKS,
  WAYWEAVER_R_RADIUS,
  WAYWEAVER_R_RANGE,
  WAYWEAVER_W_DURATION_TICKS,
  WAYWEAVER_W_RADIUS,
  WAYWEAVER_W_RANGE,
  WAYWEAVER_W_TOWER_AS,
  WINDPLUME_PIERCING_SHOT_INTERVAL,
  WINDPLUME_W_RANGE_BONUS,
  computeDuskbellEPreview,
  computeDuskbellQPreview,
  computeDuskbellRPreview,
  computeDuskbellWPreview,
  computeIronwallEPreview,
  computeIronwallQPreview,
  computeIronwallRPreview,
  computeIronwallWPreview,
  computeLanternkeeperEPreview,
  computeLanternkeeperQPreview,
  computeLanternkeeperRPreview,
  computeLanternkeeperWPreview,
  computeNightswallowEPreview,
  computeNightswallowQPreview,
  computeNightswallowRExecuteThreshold,
  computeNightswallowRSplashTargets,
  computeNightswallowWBlinkPreview,
  computeStarsparkEPreview,
  computeStarsparkQPreview,
  computeStarsparkRPreview,
  computeStarsparkWPreview,
  computeTidebreakerEPreview,
  computeTidebreakerQPreview,
  computeTidebreakerRPreview,
  computeTidebreakerWPreview,
  computeWayweaverEPreview,
  computeWayweaverQPreview,
  computeWayweaverRPreview,
  computeWayweaverWPreview,
  computeWindplumeEPreview,
  computeWindplumeQPreview,
  computeWindplumeRPreview,
  computeWindplumeWPreview,
  createHeroSystem,
  getXpToNextLevel,
  resolveNightswallowRTarget,
  type NightswallowPlayBounds,
} from '../sim/heroes';
import {
  SKILL_KEY_LABEL,
  buildPlayerSkillBarFromWorld,
  mountSkillBar,
} from './skillBar';

type ShowcaseHeroId = HeroId;

const ALL_SHOWCASE_HERO_IDS: readonly ShowcaseHeroId[] = [
  'windplume',
  'ironwall',
  'duskbell',
  'tidebreaker',
  'nightswallow',
  'starspark',
  'lanternkeeper',
  'wayweaver',
];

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
const COLOR_SHIELD_CYAN = '#8ef2ff';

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
  heroId: ShowcaseHeroId;
  slot: SkillSlot;
  origin: Vec2;
  aimDir: Vec2;
  age: number;
  duration: number;
  isQ2?: boolean;
  targetPos?: Vec2;
}

const canvas = document.getElementById('arena') as HTMLCanvasElement;
const ctx2d = canvas.getContext('2d')!;
const skillbarMount = document.getElementById('skillbar-mount')!;
const waveReadout = document.getElementById('wave-readout')!;
const goldReadout = document.getElementById('gold-readout')!;
const beaconReadout = document.getElementById('beacon-readout')!;
const logBanner = document.getElementById('combat-banner')!;
const brandTitle = document.getElementById('brand-title');
const buildLoadoutMeta = document.getElementById('build-loadout-meta');

type BuildLoadoutMode = 'none' | 'path0' | 'path1';

canvas.width = VIEW_W;
canvas.height = VIEW_H;

const heroSystem = createHeroSystem();
let activeHeroId: ShowcaseHeroId = resolveInitialHeroFromQuery();
let activeStartLevel = resolveInitialLevelFromQuery();
let activeBuildLoadout: BuildLoadoutMode = resolveInitialBuildLoadoutFromQuery(activeHeroId);
let lastLoadoutMetaText = '';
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
const seenLanternZoneIds = new Set<number>();
const lanternCueLog: Array<{ kind: 'r_cast' | 'r_deflect' | 'r_save' | 'r_bloom'; tick: number }> = [];
let lanternAudioCtx: AudioContext | null = null;
let lanternSanctuaryFlashAge = 99;
let lanternFlashTone: 'cast' | 'save' | 'bloom' = 'cast';
let lastLanternDeflectCueTime = -10;
let pendingLanternClutchBurst = 0;

function playLanternCue(kind: 'r_cast' | 'r_deflect' | 'r_save' | 'r_bloom', intensity = 1): void {
  const tick = latestView ? latestView.tick : 0;
  if (kind === 'r_deflect' && elapsedTime - lastLanternDeflectCueTime < 0.18) {
    return;
  }
  if (kind === 'r_deflect') {
    lastLanternDeflectCueTime = elapsedTime;
  }
  lanternCueLog.push({ kind, tick });
  if (lanternCueLog.length > 32) {
    lanternCueLog.shift();
  }
  try {
    const AudioCtor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtor) return;
    if (!lanternAudioCtx) {
      lanternAudioCtx = new AudioCtor();
    }
    if (lanternAudioCtx.state === 'suspended') {
      void lanternAudioCtx.resume().catch(() => {});
    }
    const ac = lanternAudioCtx;
    const now = ac.currentTime;
    const playTone = (
      freq: number,
      delay: number,
      dur: number,
      peakGain: number,
      type: OscillatorType = 'sine',
    ) => {
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now + delay);
      gain.gain.setValueAtTime(0.0001, now + delay);
      gain.gain.linearRampToValueAtTime(peakGain, now + delay + 0.014);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + delay + dur);
      osc.connect(gain);
      gain.connect(ac.destination);
      osc.start(now + delay);
      osc.stop(now + delay + dur + 0.02);
    };

    if (kind === 'r_cast') {
      // Beat 1: Crisp temple bell C5 + warm open-fifth G5 + golden shimmer D6
      playTone(523.25, 0, 1.05, 0.12, 'triangle');
      playTone(783.99, 0.02, 0.95, 0.09, 'sine');
      playTone(1174.66, 0.05, 0.72, 0.05, 'sine');
    } else if (kind === 'r_deflect') {
      // Beat 2a: Tactile amber crystal parry ping, rising slightly with blocked intensity
      const pitchMult = Math.min(1.22, 1 + Math.max(0, intensity - 1) * 0.08);
      playTone(880 * pitchMult, 0, 0.19, 0.075, 'triangle');
      playTone(1318.5 * pitchMult, 0.015, 0.15, 0.045, 'sine');
    } else if (kind === 'r_save') {
      // Beat 2b: Luminous 3-note ascending major-triad rescue chime ("救下来了!")
      playTone(1046.5, 0, 0.34, 0.095, 'triangle');
      playTone(1318.5, 0.055, 0.38, 0.095, 'triangle');
      playTone(1568.0, 0.11, 0.52, 0.11, 'sine');
    } else if (kind === 'r_bloom') {
      // Beat 3: Warm resolving major-9th harp/bell bloom on end-heal expiry
      playTone(349.23, 0, 0.78, 0.08, 'sine');
      playTone(523.25, 0.02, 0.85, 0.09, 'triangle');
      playTone(880.0, 0.06, 0.75, 0.07, 'sine');
      playTone(1046.5, 0.09, 0.9, 0.085, 'sine');
      playTone(1174.66, 0.14, 0.72, 0.055, 'sine');
    }
  } catch {
    // Graceful no-op in headless/restricted audio environments
  }
}

type IronwallCueKind =
  | 'q_slam'
  | 'q_refund'
  | 'w_bastion'
  | 'e_taunt'
  | 'passive_wave'
  | 'r_cast'
  | 'r_tremor'
  | 'r_detonate';

const seenIronwallZoneIds = new Set<number>();
const ironwallCueLog: Array<{ kind: IronwallCueKind; tick: number }> = [];
let ironwallFlashAge = 99;
let ironwallFlashTone: 'cast' | 'tremor' | 'detonate' | 'wave' = 'cast';
let ironwallShakeAge = 99;

function playIronwallCue(kind: IronwallCueKind): void {
  const tick = latestView ? latestView.tick : 0;
  ironwallCueLog.push({ kind, tick });
  if (ironwallCueLog.length > 48) {
    ironwallCueLog.shift();
  }
  try {
    const AudioCtor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtor) return;
    if (!lanternAudioCtx) {
      lanternAudioCtx = new AudioCtor();
    }
    if (lanternAudioCtx.state === 'suspended') {
      void lanternAudioCtx.resume().catch(() => {});
    }
    const ac = lanternAudioCtx;
    const now = ac.currentTime;
    const playSweep = (
      startFreq: number,
      endFreq: number,
      delay: number,
      dur: number,
      peakGain: number,
      type: OscillatorType = 'triangle',
    ) => {
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(Math.max(24, startFreq), now + delay);
      osc.frequency.exponentialRampToValueAtTime(Math.max(24, endFreq), now + delay + dur);
      gain.gain.setValueAtTime(0.0001, now + delay);
      gain.gain.linearRampToValueAtTime(peakGain, now + delay + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + delay + dur);
      osc.connect(gain);
      gain.connect(ac.destination);
      osc.start(now + delay);
      osc.stop(now + delay + dur + 0.02);
    };

    if (kind === 'q_slam') {
      playSweep(118, 46, 0, 0.24, 0.13, 'triangle');
      playSweep(240, 140, 0.01, 0.16, 0.06, 'sawtooth');
    } else if (kind === 'q_refund') {
      playSweep(392, 400, 0, 0.22, 0.07, 'triangle');
      playSweep(587.33, 594, 0.055, 0.28, 0.08, 'sine');
    } else if (kind === 'w_bastion') {
      playSweep(146.83, 110, 0, 0.34, 0.1, 'triangle');
      playSweep(440, 659.25, 0.03, 0.28, 0.065, 'sine');
    } else if (kind === 'e_taunt') {
      playSweep(146.83, 130.81, 0, 0.42, 0.11, 'sawtooth');
      playSweep(220, 196, 0.02, 0.38, 0.08, 'triangle');
    } else if (kind === 'passive_wave') {
      playSweep(96, 38, 0, 0.34, 0.14, 'triangle');
      playSweep(329.63, 293.66, 0.02, 0.3, 0.065, 'sine');
    } else if (kind === 'r_cast') {
      // Beat 1: Subterranean monolith slam + low bronze fifth chord
      playSweep(86, 32, 0, 0.56, 0.16, 'triangle');
      playSweep(164.81, 160, 0.02, 0.72, 0.1, 'triangle');
      playSweep(246.94, 244, 0.04, 0.68, 0.075, 'sine');
    } else if (kind === 'r_tremor') {
      // Beat 2: Rhythmic 0.50s seismic pulse thud
      playSweep(92, 46, 0, 0.18, 0.095, 'triangle');
      playSweep(185, 138, 0.01, 0.14, 0.04, 'sine');
    } else if (kind === 'r_detonate') {
      // Beat 3: Massive Lv12 tectonic rupture + resonant bronze-gold chord
      playSweep(110, 34, 0, 0.75, 0.17, 'triangle');
      playSweep(220, 218, 0.015, 0.72, 0.1, 'sawtooth');
      playSweep(329.63, 330, 0.04, 0.78, 0.085, 'triangle');
      playSweep(440, 444, 0.07, 0.85, 0.075, 'sine');
    }
  } catch {
    // Graceful no-op in headless/restricted audio environments
  }
}

type WindplumeCueKind =
  | 'q_volley'
  | 'w_dash'
  | 'e_focus'
  | 'pierce_shot'
  | 'r_cast'
  | 'r_snipe';

const seenWindplumeZoneIds = new Set<number>();
const windplumeCueLog: Array<{ kind: WindplumeCueKind; tick: number }> = [];

function playWindplumeCue(kind: WindplumeCueKind): void {
  const tick = latestView ? latestView.tick : 0;
  windplumeCueLog.push({ kind, tick });
  if (windplumeCueLog.length > 48) {
    windplumeCueLog.shift();
  }
  try {
    const AudioCtor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtor) return;
    if (!lanternAudioCtx) {
      lanternAudioCtx = new AudioCtor();
    }
    if (lanternAudioCtx.state === 'suspended') {
      void lanternAudioCtx.resume().catch(() => {});
    }
    const ac = lanternAudioCtx;
    const now = ac.currentTime;
    const playTone = (
      startFreq: number,
      endFreq: number,
      delay: number,
      dur: number,
      peakGain: number,
      type: OscillatorType = 'triangle',
    ) => {
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(Math.max(40, startFreq), now + delay);
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), now + delay + dur);
      gain.gain.setValueAtTime(0.0001, now + delay);
      gain.gain.linearRampToValueAtTime(peakGain, now + delay + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + delay + dur);
      osc.connect(gain);
      gain.connect(ac.destination);
      osc.start(now + delay);
      osc.stop(now + delay + dur + 0.02);
    };

    if (kind === 'q_volley') {
      // Crisp 3-tap feathered fan flutter
      playTone(620, 440, 0, 0.11, 0.07, 'triangle');
      playTone(740, 520, 0.025, 0.11, 0.065, 'triangle');
      playTone(880, 610, 0.05, 0.12, 0.06, 'sine');
    } else if (kind === 'w_dash') {
      // Airy slipstream whoosh + soft cyclone breeze
      playTone(360, 780, 0, 0.18, 0.075, 'sine');
      playTone(540, 320, 0.04, 0.22, 0.055, 'triangle');
    } else if (kind === 'e_focus') {
      // Taut bowstring harmonic ping
      playTone(587.33, 880, 0, 0.18, 0.075, 'triangle');
      playTone(1174.66, 1174.66, 0.03, 0.2, 0.045, 'sine');
    } else if (kind === 'pierce_shot') {
      // Restrained razor-clean emerald wind-snap ONLY when 4th arrow actually fires
      playTone(987.77, 1480, 0, 0.14, 0.08, 'triangle');
      playTone(1318.5, 1760, 0.018, 0.15, 0.05, 'sine');
    } else if (kind === 'r_cast') {
      // Resonant longbow release + soaring gale sweep
      playTone(220, 660, 0, 0.34, 0.11, 'triangle');
      playTone(440, 990, 0.03, 0.38, 0.085, 'sine');
      playTone(880, 1320, 0.06, 0.34, 0.06, 'sine');
    } else if (kind === 'r_snipe') {
      // Crisp emerald-gold sniper chime for flying / >=450px +20% bonus hit
      playTone(1046.5, 1052, 0, 0.26, 0.085, 'triangle');
      playTone(1568.0, 1574, 0.04, 0.32, 0.075, 'sine');
    }
  } catch {
    // Graceful no-op in headless/restricted audio environments
  }
}

type StarsparkCueKind =
  | 'q_cast'
  | 'q_expand'
  | 'w_trail'
  | 'e_vortex'
  | 'r_telegraph'
  | 'r_impact'
  | 'chain_detonate';

const seenStarsparkZoneIds = new Set<number>();
const starsparkCueLog: Array<{ kind: StarsparkCueKind; tick: number }> = [];

function playStarsparkCue(kind: StarsparkCueKind): void {
  const tick = latestView ? latestView.tick : 0;
  starsparkCueLog.push({ kind, tick });
  if (starsparkCueLog.length > 48) {
    starsparkCueLog.shift();
  }
  try {
    const AudioCtor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtor) return;
    if (!lanternAudioCtx) {
      lanternAudioCtx = new AudioCtor();
    }
    if (lanternAudioCtx.state === 'suspended') {
      void lanternAudioCtx.resume().catch(() => {});
    }
    const ac = lanternAudioCtx;
    const now = ac.currentTime;
    const playTone = (
      startFreq: number,
      endFreq: number,
      delay: number,
      dur: number,
      peakGain: number,
      type: OscillatorType = 'sine',
    ) => {
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(Math.max(40, startFreq), now + delay);
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), now + delay + dur);
      gain.gain.setValueAtTime(0.0001, now + delay);
      gain.gain.linearRampToValueAtTime(peakGain, now + delay + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + delay + dur);
      osc.connect(gain);
      gain.connect(ac.destination);
      osc.start(now + delay);
      osc.stop(now + delay + dur + 0.02);
    };

    if (kind === 'q_cast') {
      playTone(520, 780, 0, 0.16, 0.075, 'triangle');
    } else if (kind === 'q_expand') {
      playTone(659.25, 1046.5, 0, 0.22, 0.09, 'triangle');
      playTone(1318.5, 1568, 0.03, 0.2, 0.06, 'sine');
    } else if (kind === 'w_trail') {
      playTone(320, 560, 0, 0.28, 0.08, 'sawtooth');
      playTone(640, 480, 0.03, 0.26, 0.05, 'sine');
    } else if (kind === 'e_vortex') {
      playTone(740, 310, 0, 0.26, 0.085, 'triangle');
      playTone(880, 1174.66, 0.06, 0.22, 0.065, 'sine');
    } else if (kind === 'r_telegraph') {
      playTone(293.66, 587.33, 0, 0.45, 0.09, 'sine');
      playTone(440, 880, 0.04, 0.42, 0.07, 'triangle');
    } else if (kind === 'r_impact') {
      playTone(130, 42, 0, 0.52, 0.15, 'triangle');
      playTone(392, 196, 0.02, 0.45, 0.09, 'sawtooth');
      playTone(784, 1174.66, 0.05, 0.42, 0.07, 'sine');
    } else if (kind === 'chain_detonate') {
      playTone(880, 1318.5, 0, 0.24, 0.09, 'triangle');
      playTone(1318.5, 1760, 0.04, 0.28, 0.075, 'sine');
    }
  } catch {
    // Graceful no-op in headless/restricted audio environments
  }
}

type TidebreakerCueKind =
  | 'q1_dash'
  | 'q2_slash'
  | 'q2_execute'
  | 'w_stance'
  | 'w_burst'
  | 'e_tether'
  | 'r_cleave'
  | 'r_shatter';

const seenTidebreakerZoneIds = new Set<number>();
const tidebreakerCueLog: Array<{ kind: TidebreakerCueKind; tick: number }> = [];

function playTidebreakerCue(kind: TidebreakerCueKind): void {
  const tick = latestView ? latestView.tick : 0;
  tidebreakerCueLog.push({ kind, tick });
  if (tidebreakerCueLog.length > 48) {
    tidebreakerCueLog.shift();
  }
  try {
    const AudioCtor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtor) return;
    if (!lanternAudioCtx) {
      lanternAudioCtx = new AudioCtor();
    }
    if (lanternAudioCtx.state === 'suspended') {
      void lanternAudioCtx.resume().catch(() => {});
    }
    const ac = lanternAudioCtx;
    const now = ac.currentTime;
    const playTone = (
      startFreq: number,
      endFreq: number,
      delay: number,
      dur: number,
      peakGain: number,
      type: OscillatorType = 'triangle',
    ) => {
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(Math.max(36, startFreq), now + delay);
      osc.frequency.exponentialRampToValueAtTime(Math.max(36, endFreq), now + delay + dur);
      gain.gain.setValueAtTime(0.0001, now + delay);
      gain.gain.linearRampToValueAtTime(peakGain, now + delay + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + delay + dur);
      osc.connect(gain);
      gain.connect(ac.destination);
      osc.start(now + delay);
      osc.stop(now + delay + dur + 0.02);
    };

    if (kind === 'q1_dash') {
      playTone(260, 140, 0, 0.2, 0.1, 'sawtooth');
      playTone(420, 290, 0.02, 0.16, 0.06, 'triangle');
    } else if (kind === 'q2_slash') {
      playTone(360, 190, 0, 0.2, 0.105, 'sawtooth');
      playTone(580, 390, 0.02, 0.17, 0.065, 'triangle');
    } else if (kind === 'q2_execute') {
      playTone(520, 220, 0, 0.24, 0.12, 'sawtooth');
      playTone(880, 1174.66, 0.03, 0.22, 0.075, 'triangle');
    } else if (kind === 'w_stance') {
      playTone(146.83, 220, 0, 0.34, 0.095, 'triangle');
      playTone(293.66, 329.63, 0.04, 0.28, 0.06, 'sine');
    } else if (kind === 'w_burst') {
      playTone(120, 48, 0, 0.38, 0.14, 'triangle');
      playTone(392, 587.33, 0.03, 0.32, 0.08, 'sine');
    } else if (kind === 'e_tether') {
      playTone(480, 210, 0, 0.22, 0.095, 'sawtooth');
      playTone(310, 190, 0.05, 0.18, 0.065, 'triangle');
    } else if (kind === 'r_cleave') {
      playTone(165, 55, 0, 0.54, 0.15, 'sawtooth');
      playTone(330, 180, 0.03, 0.46, 0.1, 'triangle');
      playTone(660, 440, 0.06, 0.38, 0.065, 'sine');
    } else if (kind === 'r_shatter') {
      playTone(987.77, 1480, 0, 0.2, 0.09, 'triangle');
      playTone(1318.5, 659.25, 0.03, 0.24, 0.075, 'sawtooth');
    }
  } catch {
    // Graceful no-op in headless/restricted audio environments
  }
}

function resolveInitialHeroFromQuery(): ShowcaseHeroId {
  const param = new URLSearchParams(window.location.search).get('hero');
  if (ALL_SHOWCASE_HERO_IDS.includes(param as ShowcaseHeroId)) {
    return param as ShowcaseHeroId;
  }
  return 'windplume';
}

function resolveInitialLevelFromQuery(): number {
  const raw = new URLSearchParams(window.location.search).get('lv');
  if (raw === '1') return 1;
  if (raw === '12') return 12;
  return 6;
}

function resolveInitialBuildLoadoutFromQuery(heroId: ShowcaseHeroId): BuildLoadoutMode {
  const raw = new URLSearchParams(window.location.search).get('build')?.trim();
  if (!raw || raw === 'none') {
    return 'none';
  }
  if (raw === '0' || raw === 'path0' || raw === 'a' || raw === 'A') {
    return 'path0';
  }
  if (raw === '1' || raw === 'path1' || raw === 'b' || raw === 'B') {
    return 'path1';
  }
  const paths = getHeroBuildPaths(heroId);
  const idx = paths.findIndex((p) => p.id === raw);
  if (idx === 0) return 'path0';
  if (idx === 1) return 'path1';
  return 'none';
}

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

function syncHeaderActiveButtons(): void {
  const heroDef = getHeroDefinition(activeHeroId);
  if (brandTitle) {
    brandTitle.textContent = `烽垣三路 · ${heroDef.name}实战`;
  }
  for (const id of ALL_SHOWCASE_HERO_IDS) {
    document
      .getElementById(`btn-hero-${id}`)
      ?.classList.toggle('is-active', id === activeHeroId);
  }
  for (const lv of [1, 6, 12] as const) {
    document
      .getElementById(`btn-lv${lv}`)
      ?.classList.toggle('is-active', lv === activeStartLevel);
  }
  const paths = getHeroBuildPaths(heroDef);
  const btnNone = document.getElementById('btn-build-none');
  const btnP0 = document.getElementById('btn-build-0');
  const btnP1 = document.getElementById('btn-build-1');
  btnNone?.classList.toggle('is-active', activeBuildLoadout === 'none');
  if (btnP0 && paths[0]) {
    btnP0.textContent = `A · ${paths[0].name}（${paths[0].playstyleTag}）`;
    btnP0.title = paths[0].summary;
    btnP0.classList.toggle('is-active', activeBuildLoadout === 'path0');
  }
  if (btnP1 && paths[1]) {
    btnP1.textContent = `B · ${paths[1].name}（${paths[1].playstyleTag}）`;
    btnP1.title = paths[1].summary;
    btnP1.classList.toggle('is-active', activeBuildLoadout === 'path1');
  }
}

function resetBattle(
  level: number,
  heroId: ShowcaseHeroId = activeHeroId,
  loadoutMode: BuildLoadoutMode = activeBuildLoadout,
): void {
  activeHeroId = heroId;
  activeStartLevel = level;
  activeBuildLoadout = loadoutMode;
  lastLoadoutMetaText = '';
  const heroPaths = getHeroBuildPaths(heroId);
  const selectedBuildPath =
    loadoutMode === 'path0'
      ? heroPaths[0] ?? null
      : loadoutMode === 'path1'
        ? heroPaths[1] ?? null
        : null;
  let pendingBuildGold = selectedBuildPath
    ? selectedBuildPath.items.reduce(
        (sum, id) => sum + (getItemDefinition(id)?.cost ?? 1200),
        0,
      )
    : 0;
  let pendingRestoreVitalsAfterEquip = Boolean(selectedBuildPath);
  heroSystem.reset();
  floaters.length = 0;
  castVfxList.length = 0;
  seenLanternZoneIds.clear();
  lanternCueLog.length = 0;
  lanternSanctuaryFlashAge = 99;
  lastLanternDeflectCueTime = -10;
  pendingLanternClutchBurst = 0;
  seenIronwallZoneIds.clear();
  ironwallCueLog.length = 0;
  ironwallFlashAge = 99;
  ironwallShakeAge = 99;
  seenWindplumeZoneIds.clear();
  windplumeCueLog.length = 0;
  seenStarsparkZoneIds.clear();
  starsparkCueLog.length = 0;
  seenTidebreakerZoneIds.clear();
  tidebreakerCueLog.length = 0;
  lastMoveX = 0;
  lastMoveY = 0;

  let pendingStartLevel = level;
  let nightswallowExecuteTargetPrimed = false;
  let lanternShowcaseReady = false;
  const leveledCompanionIds = new Set<EntityId>();
  const buffedEnemyIds = new Set<EntityId>();
  const sandboxHooks = {
    ...heroSystem.hooks,
    onHeroTick(
      ctx: Parameters<NonNullable<typeof heroSystem.hooks.onHeroTick>>[0],
      hero: UnitState,
    ) {
      if (pendingBuildGold > 0 && hero.isPlayer) {
        const grant = pendingBuildGold;
        pendingBuildGold = 0;
        ctx.addGold(grant, 'sandbox_build_loadout');
      }
      if (pendingStartLevel > 1 && hero.isPlayer) {
        let totalXp = 0;
        for (let lv = hero.level ?? 1; lv < pendingStartLevel; lv += 1) {
          totalXp += getXpToNextLevel(lv);
        }
        if (totalXp > 0) {
          heroSystem.grantXp(hero, totalXp, ctx);
        }
        hero.hp =
          heroId === 'tidebreaker'
            ? Math.round(hero.maxHp * 0.45)
            : heroId === 'lanternkeeper'
              ? Math.round(hero.maxHp * 0.65)
              : hero.maxHp;
        hero.mana = hero.maxMana;
        pendingStartLevel = 1;
      }
      if (
        pendingRestoreVitalsAfterEquip &&
        hero.isPlayer &&
        selectedBuildPath &&
        (hero.items?.length ?? 0) >= selectedBuildPath.items.length
      ) {
        hero.hp =
          heroId === 'tidebreaker'
            ? Math.round(hero.maxHp * 0.45)
            : heroId === 'lanternkeeper'
              ? Math.round(hero.maxHp * 0.65)
              : hero.maxHp;
        hero.mana = hero.maxMana;
        pendingRestoreVitalsAfterEquip = false;
      }
      // For Lanternkeeper showcase, level companion ally hero and prime low HP (<40%) so Q emergency heal,
      // F ally-vs-tower shield, and R team-wide clutch save are immediately tangible!
      if (heroId === 'lanternkeeper' && !hero.isPlayer && hero.team === 'ally') {
        if (!leveledCompanionIds.has(hero.id)) {
          leveledCompanionIds.add(hero.id);
          let compXp = 0;
          for (let lv = hero.level ?? 1; lv < level; lv += 1) {
            compXp += getXpToNextLevel(lv);
          }
          if (compXp > 0) {
            heroSystem.grantXp(hero, compXp, ctx);
          }
          hero.hp = Math.round(hero.maxHp * 0.34);
          hero.mana = hero.maxMana;
        }
        if (!lanternShowcaseReady) {
          // Keep companion primed in <40% critical threshold throughout the brief intro walk
          hero.hp = Math.min(hero.hp, Math.round(hero.maxHp * 0.34));
        }
        if (pendingLanternClutchBurst > 0) {
          const enemy = ctx.world.units.find((u) => u.alive && u.team === 'enemy');
          if (enemy) {
            const burstAmt = pendingLanternClutchBurst;
            pendingLanternClutchBurst = 0;
            // Pin ally to crisp clutch HP before lethal nuke hits so invulnerability clearly saves them
            hero.hp = Math.min(hero.hp, Math.round(hero.maxHp * 0.24));
            ctx.applyDamage({
              sourceId: enemy.id,
              targetId: hero.id,
              amount: burstAmt,
              damageType: 'true',
              sourceKind: 'skill',
            });
          }
        }
      }
      // For Windplume 3-hero teamfight showcase, level frontline Ironwall & Lanternkeeper companions
      if (heroId === 'windplume' && !hero.isPlayer && hero.team === 'ally') {
        if (!leveledCompanionIds.has(hero.id)) {
          leveledCompanionIds.add(hero.id);
          let compXp = 0;
          for (let lv = hero.level ?? 1; lv < level; lv += 1) {
            compXp += getXpToNextLevel(lv);
          }
          if (compXp > 0) {
            heroSystem.grantXp(hero, compXp, ctx);
          }
          hero.hp = hero.maxHp;
          hero.mana = hero.maxMana;
        }
      }
      // Give frontline/combo/teamfight heroes sturdier wave-1 enemies so mechanics showcase clearly
      if (hero.isPlayer) {
        const minHp =
          (heroId === 'ironwall' || heroId === 'windplume') && level >= 12
            ? 1800
            : heroId === 'tidebreaker' && level >= 12
              ? 1100
              : heroId === 'starspark' && level >= 12
                ? 880
                : heroId === 'windplume'
                  ? 640
                  : heroId === 'nightswallow'
                    ? 680
                    : 480;
        for (const snap of ctx.world.units) {
          if (snap.alive && snap.team === 'enemy' && !buffedEnemyIds.has(snap.id)) {
            const live = ctx.getUnit(snap.id);
            if (live) {
              live.maxHp = Math.max(live.maxHp, minHp);
              live.hp = live.maxHp;
              live.armor = Math.max(live.armor, 20);
              buffedEnemyIds.add(live.id);
            }
          }
        }
        // For Nightswallow, once enemies are close inside R range, prime the closest enemy
        // into the R execute zone (~44% HP) while keeping others high HP so the execute-line
        // notch vs lethal lock-on contrast is immediately readable.
        if (heroId === 'nightswallow' && !nightswallowExecuteTargetPrimed) {
          const nearby = ctx.world.units
            .filter(
              (u) =>
                u.alive &&
                u.team === 'enemy' &&
                Math.hypot(u.pos.x - hero.pos.x, u.pos.y - hero.pos.y) <= NIGHTSWALLOW_R_RANGE - 60,
            )
            .sort(
              (a, b) =>
                Math.hypot(a.pos.x - hero.pos.x, a.pos.y - hero.pos.y) -
                Math.hypot(b.pos.x - hero.pos.x, b.pos.y - hero.pos.y),
            );
          if (nearby.length >= 2) {
            const primary = ctx.getUnit(nearby[0]!.id);
            if (primary) {
              primary.hp = Math.round(primary.maxHp * 0.44);
              nightswallowExecuteTargetPrimed = true;
            }
          }
        }
      }
      return heroSystem.hooks.onHeroTick?.(ctx, hero);
    },
  };

  simWorld = new SimWorld({
    seed: 20261128,
    mode: 'm0_single_lane',
    heroIds:
      heroId === 'lanternkeeper'
        ? ['lanternkeeper', 'tidebreaker']
        : heroId === 'windplume'
          ? ['windplume', 'ironwall', 'lanternkeeper']
          : heroId === 'duskbell'
            ? ['duskbell', 'windplume']
            : heroId === 'wayweaver'
              ? ['wayweaver', 'windplume']
              : [heroId],
    hooks: sandboxHooks,
  });

  latestView = simWorld.getWorldView();
  const playerId = latestView.playerHeroId;
  if (selectedBuildPath) {
    // Step once in prep to apply XP & exact loadout gold, then buy all 4 build-path items via SimWorld
    simWorld.step();
    for (const itemId of selectedBuildPath.items) {
      simWorld.enqueueCommand({
        type: 'buy_item',
        heroId: playerId,
        itemId,
      });
      simWorld.step();
    }
    simWorld.step();
  }
  simWorld.enqueueCommand({ type: 'start_wave_early' });
  latestView = simWorld.getWorldView();
  const tower = latestView.units.find((u) => u.kind === 'tower' && u.team === 'ally');

  if (
    (heroId === 'ironwall' ||
      heroId === 'lanternkeeper' ||
      heroId === 'duskbell' ||
      heroId === 'wayweaver') &&
    tower
  ) {
    const anchorX = tower.pos.x + 86;
    const anchorY = tower.pos.y - (heroId === 'lanternkeeper' || heroId === 'wayweaver' ? 110 : 84);
    for (let i = 0; i < 900; i += 1) {
      const view = simWorld.getWorldView();
      const h = view.units.find((u) => u.id === playerId);
      const enemies = view.units.filter((u) => u.alive && u.team === 'enemy');
      if (h) {
        const dx = anchorX - h.pos.x;
        const dy = anchorY - h.pos.y;
        const dist = Math.hypot(dx, dy);
        if (dist > 10) {
          simWorld.enqueueCommand({
            type: 'move',
            heroId: playerId,
            dir: { x: dx / dist, y: dy / dist },
          });
        } else {
          simWorld.enqueueCommand({ type: 'move', heroId: playerId, dir: { x: 0, y: 0 } });
        }
        const checkRadius = heroId === 'lanternkeeper' || heroId === 'wayweaver' ? 320 : 200;
        if (
          dist <= 18 &&
          enemies.filter((e) => Math.hypot(e.pos.x - h.pos.x, e.pos.y - h.pos.y) <= checkRadius)
            .length >= 3
        ) {
          break;
        }
      }
      simWorld.step();
    }
  } else if (heroId === 'windplume') {
    // 3-hero teamfight formation: let Ironwall lead ~95px ahead into the enemy wave while Windplume holds crisp kiting range behind
    for (let i = 0; i < 900; i += 1) {
      const view = simWorld.getWorldView();
      const h = view.units.find((u) => u.id === playerId);
      const iw = view.units.find((u) => u.alive && u.team === 'ally' && u.heroId === 'ironwall');
      const enemies = view.units.filter((u) => u.alive && u.team === 'enemy');
      if (h) {
        const nearestEnemyDist = enemies.reduce(
          (best, e) => Math.min(best, Math.hypot(e.pos.x - h.pos.x, e.pos.y - h.pos.y)),
          Number.POSITIVE_INFINITY,
        );
        const ironwallAhead = !iw || iw.pos.y <= h.pos.y - 70;
        const shouldAdvance = (!iw || h.pos.y > iw.pos.y + 105) && nearestEnemyDist > 245;
        const targetFlankX = 532;
        const flankDx = targetFlankX - h.pos.x;
        const moveX = Math.abs(flankDx) > 8 ? Math.sign(flankDx) : 0;
        const moveY = shouldAdvance ? -1 : 0;
        const moveLen = Math.hypot(moveX, moveY);
        simWorld.enqueueCommand({
          type: 'move',
          heroId: playerId,
          dir: moveLen > 0 ? { x: moveX / moveLen, y: moveY / moveLen } : { x: 0, y: 0 },
        });
        const enemiesInAttackRange = enemies.filter(
          (e) => Math.hypot(e.pos.x - h.pos.x, e.pos.y - h.pos.y) <= 295,
        ).length;
        if (ironwallAhead && Math.abs(flankDx) <= 14 && enemiesInAttackRange >= 3) {
          break;
        }
      }
      simWorld.step();
    }
  } else {
    const engageDist =
      heroId === 'tidebreaker'
        ? 200
        : heroId === 'nightswallow'
          ? 240
          : heroId === 'starspark'
            ? 290
            : 275;
    const minEnemiesInLane = 3;
    simWorld.enqueueCommand({ type: 'move', heroId: playerId, dir: { x: 0, y: -1 } });
    for (let i = 0; i < 650; i += 1) {
      simWorld.step();
      const view = simWorld.getWorldView();
      const h = view.units.find((u) => u.id === playerId);
      const enemies = view.units.filter((u) => u.alive && u.team === 'enemy');
      if (
        h &&
        enemies.some((e) => Math.hypot(e.pos.x - h.pos.x, e.pos.y - h.pos.y) <= engageDist) &&
        enemies.length >= minEnemiesInLane
      ) {
        break;
      }
    }
  }
  lanternShowcaseReady = true;
  simWorld.enqueueCommand({ type: 'move', heroId: playerId, dir: { x: 0, y: 0 } });
  simWorld.step();
  latestView = simWorld.getWorldView();

  const hero = getHeroUnit(latestView);
  if (hero) {
    camX = hero.pos.x;
    camY = Math.max(VIEW_H * 0.5, hero.pos.y - 115);
  }
  const heroDef = getHeroDefinition(heroId);
  syncHeaderActiveButtons();
  showBanner(`${heroDef.name} Lv.${level} 已接入真实 SimWorld 战斗 · WASD 移动 · Q/F/E/R 施法`);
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
  const heroDef = getHeroDefinition(activeHeroId);

  for (const ev of events) {
    switch (ev.type) {
      case 'skill_cast': {
        if (ev.heroId !== playerId) break;
        const key = SKILL_KEY_LABEL[ev.slot];
        const def = heroDef.skills[ev.slot];
        const isQ2 = activeHeroId === 'tidebreaker' && ev.slot === 'Q' && !ev.targetPos;
        if (activeHeroId === 'lanternkeeper' && ev.slot === 'R') {
          const lkSnap = heroSystem.getLanternkeeperSnapshot(playerId, latestView.tick);
          const cleanseNote =
            lkSnap.lastRCleanseCount > 0 ? ` · 驱散 ${lkSnap.lastRCleanseCount} 控` : '';
          const durText = (lkSnap.eternalTotalDurationSeconds ?? 2.0).toFixed(1).replace(/\.0$/, '');
          showBanner(
            `✦ 不灭长明！全队 ${durText}s 无敌庇护${cleanseNote} · 抵挡伤害转回血 ✦`,
          );
          lanternSanctuaryFlashAge = 0;
          lanternFlashTone = 'cast';
          playLanternCue('r_cast');
        } else if (activeHeroId === 'ironwall') {
          const iwSnap = heroSystem.getIronwallSnapshot(playerId);
          if (ev.slot === 'Q') {
            playIronwallCue('q_slam');
            showBanner(
              `◆ 裂垣震步！顶盾聚拢 ${iwSnap.lastQHitCount} 敌${iwSnap.lastQRefunded ? ' · 返还 35% 冷却' : ''} ◆`,
            );
          } else if (ev.slot === 'W') {
            playIronwallCue('w_bastion');
            showBanner(
              `◆ 玄甲壁垒！+12% 减伤${iwSnap.towerShieldShareActive ? ` · 护塔分盾 +${iwSnap.lastSharedTowerShieldAmount ?? 0}` : ''} ◆`,
            );
          } else if (ev.slot === 'E') {
            playIronwallCue('e_taunt');
            const tSec = Math.max(0.1, iwSnap.tauntRemainingSeconds ?? 2.0).toFixed(1);
            showBanner(
              `◆ 战吼聚潮！嘲讽 ${iwSnap.lastTauntCount} 敌 ${tSec}s · 群体破甲 ◆`,
            );
          } else if (ev.slot === 'R') {
            playIronwallCue('r_cast');
            ironwallFlashAge = 0;
            ironwallFlashTone = 'cast';
            ironwallShakeAge = 0;
            const rSec = (iwSnap.sealRingTotalDurationSeconds ?? 3.0).toFixed(1).replace(/\.0$/, '');
            showBanner(
              `◆ 千钧封岳！定身 ${iwSnap.sealRingRootedCount ?? 0} 敌 ${rSec}s${iwSnap.sealRingDetonatesOnExpire ? ' · 蓄力引爆' : ''} ◆`,
            );
          }
        } else if (activeHeroId === 'duskbell') {
          const dbSnap = heroSystem.getDuskbellSnapshot(playerId);
          if (ev.slot === 'Q') {
            showBanner(
              `◆ 鸣铎震波！扇形震退 ${dbSnap.lastQHitCount} 敌${dbSnap.lastQShredCount > 0 ? ` · 削魔抗 ×${dbSnap.lastQShredCount}` : ''} ◆`,
            );
          } else if (ev.slot === 'W') {
            const extra: string[] = [];
            if (dbSnap.lastWAllyShieldedCount > 0) {
              extra.push(`护友 ×${dbSnap.lastWAllyShieldedCount}`);
            }
            if (dbSnap.lastWSharedTowerId !== null) {
              extra.push(`护塔分盾 ${Math.round(DUSKBELL_W_TOWER_SHIELD_RATIO * 100)}%`);
            }
            showBanner(
              `◆ 青钟护垣！自盾+${Math.round(DUSKBELL_W_DAMAGE_REDUCTION * 100)}%减伤${extra.length > 0 ? ` · ${extra.join(' · ')}` : ''} ◆`,
            );
          } else if (ev.slot === 'E') {
            showBanner(
              `◆ 定音镇魂！瞬时沉默 ${dbSnap.lastESilenceCount} 敌 · 向钟心聚拢 ${DUSKBELL_E_PULL_DISTANCE} 码 ◆`,
            );
          } else if (ev.slot === 'R') {
            const rDurSec = Math.round(DUSKBELL_R_DURATION_TICKS / SIM_TICK_RATE);
            showBanner(
              `◆ 巨钟镇岳！眩晕 ${dbSnap.lastRStunCount} 敌 · 展开 ${rDurSec}s 镇垣结界（友军-${Math.round(DUSKBELL_R_ALLY_DR * 100)}%伤） ◆`,
            );
          }
        } else if (activeHeroId === 'wayweaver') {
          const wwHero = getHeroUnit(latestView);
          const wwSnap = heroSystem.getWayweaverSnapshot(playerId, wwHero?.alive ?? true);
          if (ev.slot === 'Q') {
            showBanner('◆ 经纬缚阵！0.35s 落纹禁锢 · 锁 2 敌触发 180 码友军齐袭 ◆');
          } else if (ev.slot === 'W') {
            const wDurSec = Math.round(WAYWEAVER_W_DURATION_TICKS / SIM_TICK_RATE);
            showBanner(
              `◆ 巡路策旗！${wDurSec}s 旗阵（友军提速 · 友塔+${Math.round(WAYWEAVER_W_TOWER_AS * 100)}%攻速 · 空/重甲破甲） ◆`,
            );
          } else if (ev.slot === 'E') {
            showBanner(
              `◆ 折纬牵引！横向聚拢 ${wwSnap.lastEPulledCount} 敌（最远 ${WAYWEAVER_E_PULL_MAX_DISTANCE} 码）· 自提速 +${Math.round(WAYWEAVER_E_SELF_HASTE * 100)}% ◆`,
            );
          } else if (ev.slot === 'R') {
            const rDurSec = (WAYWEAVER_R_DURATION_TICKS / SIM_TICK_RATE).toFixed(1);
            const rAsPct = Math.round(
              (wwSnap.arrayBurstsOnExpire
                ? WAYWEAVER_R_ALLY_AS_BY_RANK[1]!
                : WAYWEAVER_R_ALLY_AS_BY_RANK[0]!) * 100,
            );
            showBanner(
              `◆ 天枢驰援阵！跨路落阵定身 ${wwSnap.lastRRootedCount} 敌 · ${rDurSec}s 友军/友塔+${rAsPct}%攻速${wwSnap.arrayBurstsOnExpire ? ' · 蓄归枢余震' : ''} ◆`,
            );
          }
        } else if (activeHeroId === 'windplume') {
          const wpSnap = heroSystem.getWindplumeSnapshot(playerId);
          if (ev.slot === 'Q') {
            playWindplumeCue('q_volley');
            showBanner('✦ 疾羽齐射！5 箭扇形压制 · 20% 减速 ✦');
          } else if (ev.slot === 'W') {
            playWindplumeCue('w_dash');
            showBanner(`✦ 回风踏步！气旋击退 · 2s 射程+${WINDPLUME_W_RANGE_BONUS} ✦`);
          } else if (ev.slot === 'E') {
            playWindplumeCue('e_focus');
            showBanner('✦ 猎风印羽！6s 最大生命附伤 · 对空/攻城破甲 ✦');
          } else if (ev.slot === 'R') {
            playWindplumeCue('r_cast');
            const hits = wpSnap.lastRHitCount ?? 0;
            const bonusHits = wpSnap.lastRBonusHitCount ?? 0;
            const bonusNote = bonusHits > 0 ? ` · 远狙+20% ×${bonusHits}` : '';
            const twNote = wpSnap.activeTailwinds > 0 ? ' · 铺设顺风带' : '';
            showBanner(`✦ 长风贯岳！贯穿 ${hits} 敌${bonusNote}${twNote} ✦`);
          }
        } else if (activeHeroId === 'starspark') {
          const ssSnap = heroSystem.getStarsparkSnapshot(playerId, latestView.tick);
          if (ev.slot === 'Q') {
            playStarsparkCue('q_cast');
            showBanner(
              `✦ 星弧爆裂！0.25s 聚能引爆 · 命中星灼扩至 ${STARSPARK_Q_EXPANDED_RADIUS} 码 ✦`,
            );
          } else if (ev.slot === 'W') {
            playStarsparkCue('w_trail');
            const trailSec = Math.round((STARSPARK_W_DURATION_TICKS / SIM_TICK_RATE) * 10) / 10;
            showBanner(`✦ 炽焰星轨！铺设 ${trailSec}s 焦土减速叠星灼 ✦`);
          } else if (ev.slot === 'E') {
            playStarsparkCue('e_vortex');
            const manaNote = ssSnap.lastEManaRestored > 0 ? ` · 回复 +${ssSnap.lastEManaRestored} 蓝` : '';
            showBanner(`✦ 聚星折跃！引力聚怪叠星灼${manaNote} ✦`);
          } else if (ev.slot === 'R') {
            playStarsparkCue('r_telegraph');
            const stunSec = Math.round((STARSPARK_R_STUN_TICKS / SIM_TICK_RATE) * 100) / 100;
            const lv12Note = (hero?.level ?? 1) >= 12 ? ' · 12级+3颗小星陨' : '';
            showBanner(
              `✦ 陨星天坠！0.85s 星图预警 · 眩晕 ${stunSec}s + 满层星灼${lv12Note} ✦`,
            );
          }
        } else if (activeHeroId === 'tidebreaker') {
          const tbSnap = heroSystem.getTidebreakerSnapshot(playerId, hero);
          if (ev.slot === 'Q') {
            if (isQ2) {
              const execCount = tbSnap.lastQ2ExecuteCount ?? 0;
              if (execCount <= 0) {
                playTidebreakerCue('q2_slash');
              }
              const execNote =
                execCount > 0 ? ` · 残血斩杀命中 ${execCount} 敌` : '';
              showBanner(`◆ 回潮斩！145 码环斩 · <35% 血 +30% 斩杀${execNote} ◆`);
            } else {
              playTidebreakerCue('q1_dash');
              const q2DurSec = Math.round(def.duration?.[0] ?? 3);
              showBanner(
                tbSnap.q2Ready
                  ? `◆ 踏浪斩！动态突进 · ${q2DurSec}s 免费二段「回潮斩」就绪 ◆`
                  : '◆ 踏浪斩！动态突进横斩 ◆',
              );
            }
          } else if (ev.slot === 'W') {
            playTidebreakerCue('w_stance');
            showBanner('◆ 饮潮架势！20% 减伤蓄伤 · 结束 190 码反震并按阶回血 ◆');
          } else if (ev.slot === 'E') {
            playTidebreakerCue('e_tether');
            showBanner('◆ 断流锁刃！380 码穿透减速 · 拉近精英/攻城并挂 3s 裂浪印记 ◆');
          } else if (ev.slot === 'R') {
            playTidebreakerCue('r_cleave');
            const shatterPart =
              (tbSnap.lastRShieldShatterCount ?? 0) > 0
                ? ` · 破盾 ${tbSnap.lastRShieldShatterCount} 敌`
                : '';
            const rRefundPct =
              Number.isFinite(tbSnap.lastRRefundPercent) && tbSnap.lastRRefundPercent > 0
                ? Math.round(tbSnap.lastRRefundPercent)
                : 0;
            const refundPart = rRefundPct > 0 ? `（返 ${rRefundPct}% CD）` : '';
            const killPart =
              tbSnap.lastRKillCount > 0
                ? ` · 斩杀 ${tbSnap.lastRKillCount}${refundPart}`
                : '';
            showBanner(`◆ 沧海一断！620×165 破盾贯通${shatterPart}${killPart} ◆`);
          }
        } else {
          showBanner(`${heroDef.name}施放 [${key}] ${isQ2 ? '回潮斩' : def.name}`);
        }
        const target = ev.targetPos ?? screenToWorld(mouseScreen);
        const dir = hero
          ? resolveAimDir({ ...hero, pos: ev.pos }, target)
          : { x: 0, y: -1 };
        castVfxList.push({
          heroId: activeHeroId,
          slot: ev.slot,
          origin: { x: ev.pos.x, y: ev.pos.y },
          aimDir: dir,
          age: 0,
          duration: ev.slot === 'R' ? 0.75 : ev.slot === 'Q' ? 0.45 : 0.48,
          isQ2,
          targetPos: ev.targetPos ? { x: ev.targetPos.x, y: ev.targetPos.y } : undefined,
        });
        break;
      }
      case 'damage': {
        if (ev.amount < 1 && ev.blocked < 1) break;
        const involvesPlayer = ev.sourceId === playerId || ev.targetId === playerId;
        if (!involvesPlayer && ev.amount < 40 && ev.blocked < 20) break;
        if (ev.amount >= 1) {
          const color =
            ev.targetId === playerId
              ? '#ffaa5c'
              : ev.damageType === 'magic'
                ? '#93d8ff'
                : ev.damageType === 'true'
                  ? '#ffffff'
                  : '#ffe7bd';
          pushMergedDamageNumber(ev.targetId, ev.pos, ev.amount, color);
        } else if (ev.blocked >= 10) {
          floaters.push({
            targetId: null,
            kind: 'heal',
            x: ev.pos.x,
            y: ev.pos.y - 26,
            amount: ev.blocked,
            label: `护盾抵挡 ${Math.round(ev.blocked)}`,
            color: COLOR_SHIELD_CYAN,
            age: 0,
            duration: 0.75,
            scale: 0.92,
          });
        }
        break;
      }
      case 'heal': {
        const healedUnit = latestView.units.find((u) => u.id === ev.targetId);
        const isAlliedHeroHeal =
          ev.targetId === playerId ||
          Boolean(healedUnit && healedUnit.team === 'ally' && healedUnit.kind === 'hero');
        if (isAlliedHeroHeal && ev.amount >= 5) {
          floaters.push({
            targetId: null,
            kind: 'heal',
            x: ev.pos.x,
            y: ev.pos.y - 30,
            amount: ev.amount,
            label: `+${Math.round(ev.amount)}`,
            color: '#4ade80',
            age: 0,
            duration: ev.amount >= 160 ? 1.25 : 0.9,
            scale: ev.amount >= 160 ? 1.28 : 1.08,
          });
        }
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
        if (hero && ev.heroId === playerId) {
          showBanner(`${heroDef.name}升至 Lv.${ev.newLevel}！`);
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
  let worldTarget: Vec2 | undefined;
  if (source === 'hud') {
    if (activeHeroId === 'lanternkeeper' && slot === 'W') {
      // Lanternkeeper HUD [F] omits targetPos so resolveLanternkeeperWTarget picks the lowest-HP ally tower/hero
      worldTarget = undefined;
    } else {
      const nearest = findNearestEnemyPos(hero);
      if (activeHeroId === 'windplume' && slot === 'W' && nearest) {
        // Windplume HUD [F] dashes AWAY from the nearest diver instead of into them
        const dx = hero.pos.x - nearest.x;
        const dy = hero.pos.y - nearest.y;
        const len = Math.hypot(dx, dy);
        worldTarget =
          len > 1e-4
            ? { x: hero.pos.x + (dx / len) * 240, y: hero.pos.y + (dy / len) * 240 }
            : { x: hero.pos.x, y: hero.pos.y + 240 };
      } else {
        worldTarget = nearest ?? { x: hero.pos.x, y: hero.pos.y - 240 };
      }
    }
  } else {
    worldTarget = screenToWorld(mouseScreen);
  }
  simWorld.enqueueCommand({
    type: 'cast_skill',
    heroId: hero.id,
    slot,
    ...(worldTarget !== undefined ? { targetPos: worldTarget } : {}),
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
  if (activeHeroId === 'lanternkeeper') {
    const hero = getHeroUnit(latestView);
    const lkSnap = hero ? heroSystem.getLanternkeeperSnapshot(hero.id, latestView.tick) : null;
    let sawBloomThisStep = false;
    for (const z of latestView.zones) {
      if (seenLanternZoneIds.has(z.id)) continue;
      if (z.label === '长明抵挡') {
        seenLanternZoneIds.add(z.id);
        floaters.push({
          targetId: null,
          kind: 'heal',
          x: z.pos.x,
          y: z.pos.y - 34,
          amount: 1,
          label: '长明抵挡!',
          color: '#fff3b0',
          age: 0,
          duration: 0.8,
          scale: 1.04,
        });
        playLanternCue('r_deflect', 1 + (lkSnap?.eternalBlockedDamage ?? 0) / 350);
      } else if (z.label === '绝境救下') {
        seenLanternZoneIds.add(z.id);
        lanternSanctuaryFlashAge = 0;
        lanternFlashTone = 'save';
        floaters.push({
          targetId: null,
          kind: 'level',
          x: z.pos.x,
          y: z.pos.y - 68,
          amount: 1,
          label: '★ 绝境救下!',
          color: '#fff3b0',
          age: 0,
          duration: 1.45,
          scale: 1.38,
        });
        showBanner(
          `✦ 长明庇护挡下 ${lkSnap?.eternalBlockedDamage ?? 0} ✦`,
        );
        playLanternCue('r_save');
      } else if (z.label === '长明绽放') {
        seenLanternZoneIds.add(z.id);
        sawBloomThisStep = true;
      }
    }
    if (sawBloomThisStep && lkSnap) {
      lanternSanctuaryFlashAge = 0;
      lanternFlashTone = 'bloom';
      playLanternCue('r_bloom');
      const totalSaves = lkSnap.lastRLethalSaveCount ?? 0;
      const totalBlocked = lkSnap.lastRTotalBlocked ?? 0;
      const totalHeal = lkSnap.lastRTotalHeal ?? 0;
      const head = totalSaves > 0 ? `绝境救下 ${totalSaves}人！` : '全队稳稳接住！';
      const detailParts: string[] = [];
      if (totalBlocked > 0) detailParts.push(`共抵挡 ${totalBlocked}`);
      if (totalHeal > 0) detailParts.push(`团队回血 +${totalHeal}`);
      showBanner(`✦ 长明绽放 · ${head}${detailParts.length > 0 ? ` ${detailParts.join(' · ')}` : ''} ✦`);
    }
  } else if (activeHeroId === 'ironwall') {
    const hero = getHeroUnit(latestView);
    const iwSnap = hero ? heroSystem.getIronwallSnapshot(hero.id) : null;
    for (const z of latestView.zones) {
      if (seenIronwallZoneIds.has(z.id)) continue;
      if (z.label === '裂垣返冷') {
        seenIronwallZoneIds.add(z.id);
        playIronwallCue('q_refund');
        floaters.push({
          targetId: null,
          kind: 'level',
          x: z.pos.x,
          y: z.pos.y - 52,
          amount: 1,
          label: '★ 聚敌返35%CD!',
          color: '#fff3b0',
          age: 0,
          duration: 1.25,
          scale: 1.22,
        });
      } else if (z.label === '磐岩承压') {
        seenIronwallZoneIds.add(z.id);
        playIronwallCue('passive_wave');
        ironwallFlashAge = 0;
        ironwallFlashTone = 'wave';
        ironwallShakeAge = 0;
        floaters.push({
          targetId: null,
          kind: 'level',
          x: z.pos.x,
          y: z.pos.y - 58,
          amount: 1,
          label: '★ 磐岩震波!',
          color: '#f3d08a',
          age: 0,
          duration: 1.25,
          scale: 1.26,
        });
      } else if (z.label === '千钧震波') {
        seenIronwallZoneIds.add(z.id);
        playIronwallCue('r_tremor');
        ironwallFlashAge = 0;
        ironwallFlashTone = 'tremor';
      } else if (z.label === '千钧引爆') {
        seenIronwallZoneIds.add(z.id);
        playIronwallCue('r_detonate');
        ironwallFlashAge = 0;
        ironwallFlashTone = 'detonate';
        ironwallShakeAge = 0;
        floaters.push({
          targetId: null,
          kind: 'level',
          x: z.pos.x,
          y: z.pos.y - 68,
          amount: 1,
          label: '★ 千钧引爆!',
          color: '#fff3b0',
          age: 0,
          duration: 1.5,
          scale: 1.42,
        });
        showBanner(
          `◆ 震裂命中 ${iwSnap?.lastRDetonateHitCount ?? 0} 敌 · 35% 减速 1.5s ◆`,
        );
      }
    }
  } else if (activeHeroId === 'windplume') {
    for (const z of latestView.zones) {
      if (seenWindplumeZoneIds.has(z.id)) continue;
      if (z.label === '贯风穿刺') {
        seenWindplumeZoneIds.add(z.id);
        playWindplumeCue('pierce_shot');
      } else if (z.label === '长风远狙') {
        seenWindplumeZoneIds.add(z.id);
        playWindplumeCue('r_snipe');
        floaters.push({
          targetId: null,
          kind: 'level',
          x: z.pos.x,
          y: z.pos.y - 44,
          amount: 1,
          label: '★ 远狙+20%!',
          color: '#fef08a',
          age: 0,
          duration: 1.15,
          scale: 1.18,
        });
      }
    }
  } else if (activeHeroId === 'starspark') {
    for (const z of latestView.zones) {
      if (seenStarsparkZoneIds.has(z.id)) continue;
      if (z.label === '星弧扩爆') {
        seenStarsparkZoneIds.add(z.id);
        playStarsparkCue('q_expand');
      } else if (z.label === '陨星焦坑') {
        seenStarsparkZoneIds.add(z.id);
        playStarsparkCue('r_impact');
        const stunSec = Math.round((STARSPARK_R_STUN_TICKS / SIM_TICK_RATE) * 100) / 100;
        const craterSec = Math.round((STARSPARK_R_CRATER_DURATION_TICKS / SIM_TICK_RATE) * 10) / 10;
        showBanner(`✦ 陨星坠击！眩晕 ${stunSec}s · ${craterSec}s 焦坑持续灼烧 ✦`);
      } else if (z.label === '余烬星链') {
        seenStarsparkZoneIds.add(z.id);
        playStarsparkCue('chain_detonate');
        floaters.push({
          targetId: null,
          kind: 'level',
          x: z.pos.x,
          y: z.pos.y - 50,
          amount: 1,
          label: '★ 余烬连锁!',
          color: '#fef08a',
          age: 0,
          duration: 1.25,
          scale: 1.28,
        });
      }
    }
  } else if (activeHeroId === 'tidebreaker') {
    for (const z of latestView.zones) {
      if (seenTidebreakerZoneIds.has(z.id)) continue;
      if (z.label === '破浪斩杀') {
        seenTidebreakerZoneIds.add(z.id);
        playTidebreakerCue('q2_execute');
        floaters.push({
          targetId: null,
          kind: 'level',
          x: z.pos.x,
          y: z.pos.y - 46,
          amount: 1,
          label: '★ 破浪斩杀!',
          color: '#fef08a',
          age: 0,
          duration: 1.2,
          scale: 1.26,
        });
      } else if (z.label === '饮潮反震') {
        seenTidebreakerZoneIds.add(z.id);
        playTidebreakerCue('w_burst');
        floaters.push({
          targetId: null,
          kind: 'level',
          x: z.pos.x,
          y: z.pos.y - 54,
          amount: 1,
          label: '★ 饮潮反震!',
          color: '#ffba7a',
          age: 0,
          duration: 1.25,
          scale: 1.26,
        });
      } else if (z.label === '断潮破盾') {
        seenTidebreakerZoneIds.add(z.id);
        playTidebreakerCue('r_shatter');
        floaters.push({
          targetId: null,
          kind: 'level',
          x: z.pos.x,
          y: z.pos.y - 50,
          amount: 1,
          label: '★ 断潮破盾!',
          color: COLOR_SHIELD_CYAN,
          age: 0,
          duration: 1.2,
          scale: 1.24,
        });
      }
    }
  }
  lanternSanctuaryFlashAge += SIM_DT;
  ironwallFlashAge += SIM_DT;
  ironwallShakeAge += SIM_DT;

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

function drawRegularPoly(x: number, y: number, r: number, sides: number, rot: number): void {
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

function drawFourPointStar(
  x: number,
  y: number,
  outerR: number,
  innerR: number,
  rot: number,
): void {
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

function drawIronwallShapePreview(
  hero: UnitState,
  slot: SkillSlot,
  aimDir: Vec2,
  alphaScale: number,
  targetPosOverride?: Vec2,
): void {
  const worldTarget = targetPosOverride ?? {
    x: hero.pos.x + aimDir.x * IRONWALL_Q_DASH_DISTANCE,
    y: hero.pos.y + aimDir.y * IRONWALL_Q_DASH_DISTANCE,
  };
  const playBounds = getM0PlayBounds(latestView);
  const unitMap = new Map<EntityId, UnitState>();
  for (const u of latestView.units) {
    if (u.alive) unitMap.set(u.id, u);
  }
  ctx2d.save();
  switch (slot) {
    case 'Q': {
      // 裂垣震步：1:1 冲锋通道 + 终点聚拢圈 + 敌军牵引落点箭头 + ≥3 敌金光返冷高亮
      const qPrev = computeIronwallQPreview(
        hero,
        latestView.units,
        worldTarget,
        latestView.mapWidth,
        latestView.mapHeight,
        playBounds,
      );
      const dashLen = Math.hypot(
        qPrev.endPos.x - qPrev.startPos.x,
        qPrev.endPos.y - qPrev.startPos.y,
      );
      const ang =
        dashLen > 1e-4
          ? Math.atan2(qPrev.endPos.y - qPrev.startPos.y, qPrev.endPos.x - qPrev.startPos.x)
          : Math.atan2(qPrev.aimDir.y, qPrev.aimDir.x);
      const halfW = IRONWALL_Q_HALF_WIDTH;
      const isBlocked = !qPrev.canCast || qPrev.blockedByRoot || qPrev.blockedByControl;
      const fillRgb = isBlocked
        ? '239, 68, 68'
        : qPrev.willRefundCd
          ? '242, 184, 75'
          : '200, 155, 84';
      const strokeRgb = isBlocked
        ? '248, 113, 113'
        : qPrev.willRefundCd
          ? '255, 243, 176'
          : '243, 208, 138';

      ctx2d.save();
      ctx2d.translate(qPrev.startPos.x, qPrev.startPos.y);
      ctx2d.rotate(ang);
      ctx2d.fillStyle = `rgba(${fillRgb}, ${(0.15 * alphaScale).toFixed(3)})`;
      ctx2d.fillRect(0, -halfW, dashLen, halfW * 2);
      ctx2d.strokeStyle = `rgba(${strokeRgb}, ${(0.9 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = !isBlocked && qPrev.willRefundCd ? 2.6 : 2;
      if (isBlocked) ctx2d.setLineDash([8, 6]);
      ctx2d.strokeRect(0, -halfW, dashLen, halfW * 2);
      ctx2d.beginPath();
      ctx2d.arc(dashLen, 0, IRONWALL_Q_END_RADIUS, 0, Math.PI * 2);
      ctx2d.fill();
      ctx2d.stroke();
      ctx2d.setLineDash([]);
      ctx2d.restore();

      // Gather point diamond + pull trajectory vectors (hidden when dead/rooted/control-locked)
      if (!isBlocked) {
        ctx2d.strokeStyle = `rgba(${strokeRgb}, ${(0.92 * alphaScale).toFixed(3)})`;
        ctx2d.lineWidth = 2;
        drawRegularPoly(qPrev.gatherPoint.x, qPrev.gatherPoint.y, 10, 4, 0);
        ctx2d.stroke();
        for (const pull of qPrev.pullPreviews) {
          const pdx = pull.toPos.x - pull.fromPos.x;
          const pdy = pull.toPos.y - pull.fromPos.y;
          const pd = Math.hypot(pdx, pdy);
          if (pd < 6) continue;
          ctx2d.strokeStyle = `rgba(${strokeRgb}, ${(0.82 * alphaScale).toFixed(3)})`;
          ctx2d.lineWidth = 2;
          ctx2d.setLineDash([5, 4]);
          ctx2d.beginPath();
          ctx2d.moveTo(pull.fromPos.x, pull.fromPos.y);
          ctx2d.lineTo(pull.toPos.x, pull.toPos.y);
          ctx2d.stroke();
          ctx2d.setLineDash([]);
          const pAng = Math.atan2(pdy, pdx);
          ctx2d.save();
          ctx2d.translate(pull.toPos.x, pull.toPos.y);
          ctx2d.rotate(pAng);
          ctx2d.fillStyle = `rgba(${strokeRgb}, ${(0.94 * alphaScale).toFixed(3)})`;
          ctx2d.beginPath();
          ctx2d.moveTo(5, 0);
          ctx2d.lineTo(-4, -3.5);
          ctx2d.lineTo(-4, 3.5);
          ctx2d.closePath();
          ctx2d.fill();
          ctx2d.restore();
        }
      }
      break;
    }
    case 'W': {
      // 玄甲壁垒（F）：1:1 260 码护塔分盾半径圈 + 精确最近友塔六角盾与连线
      const wPrev = computeIronwallWPreview(hero, latestView.units);
      const wDisabled = !wPrev.canCast || wPrev.blockedByControl;
      ctx2d.fillStyle = wDisabled
        ? `rgba(239, 68, 68, ${(0.07 * alphaScale).toFixed(3)})`
        : `rgba(142, 242, 255, ${(0.07 * alphaScale).toFixed(3)})`;
      ctx2d.beginPath();
      ctx2d.arc(hero.pos.x, hero.pos.y, wPrev.shareRadius, 0, Math.PI * 2);
      ctx2d.fill();
      ctx2d.strokeStyle = wDisabled
        ? `rgba(248, 113, 113, ${(0.68 * alphaScale).toFixed(3)})`
        : `rgba(142, 242, 255, ${(0.85 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = 2.2;
      ctx2d.setLineDash([10, 6]);
      ctx2d.stroke();
      ctx2d.setLineDash([]);

      if (!wDisabled) {
        // Self bronze-cyan bastion halo
        ctx2d.strokeStyle = `rgba(243, 208, 138, ${(0.9 * alphaScale).toFixed(3)})`;
        ctx2d.lineWidth = 2.6;
        drawRegularPoly(hero.pos.x, hero.pos.y, hero.radius + 12, 6, -elapsedTime * 0.8);
        ctx2d.stroke();

        if (wPrev.sharedTowerId !== null && wPrev.sharedTowerPos) {
          const tower = unitMap.get(wPrev.sharedTowerId);
          const towerR = tower ? tower.radius : 28;
          ctx2d.strokeStyle = `rgba(142, 242, 255, ${(0.94 * alphaScale).toFixed(3)})`;
          ctx2d.lineWidth = 3.2;
          ctx2d.beginPath();
          ctx2d.moveTo(hero.pos.x, hero.pos.y);
          ctx2d.lineTo(wPrev.sharedTowerPos.x, wPrev.sharedTowerPos.y);
          ctx2d.stroke();
          drawRegularPoly(
            wPrev.sharedTowerPos.x,
            wPrev.sharedTowerPos.y,
            towerR + 14,
            6,
            elapsedTime,
          );
          ctx2d.stroke();
        }
      }
      break;
    }
    case 'E': {
      // 战吼聚潮：1:1 220 码金铜嘲讽冲击环 + 牵引连线 + 高危攻塔/精英优先目标红金环
      const ePrev = computeIronwallEPreview(hero, latestView.units);
      const eDisabled = !ePrev.canCast || !ePrev.unlocked || ePrev.blockedByControl;
      const prioSet = new Set(ePrev.priorityTargetIds);
      ctx2d.fillStyle = eDisabled
        ? `rgba(239, 68, 68, ${(0.07 * alphaScale).toFixed(3)})`
        : `rgba(242, 184, 75, ${(0.12 * alphaScale).toFixed(3)})`;
      ctx2d.beginPath();
      ctx2d.arc(hero.pos.x, hero.pos.y, ePrev.radius, 0, Math.PI * 2);
      ctx2d.fill();
      ctx2d.strokeStyle = eDisabled
        ? `rgba(248, 113, 113, ${(0.7 * alphaScale).toFixed(3)})`
        : `rgba(242, 184, 75, ${(0.92 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = eDisabled ? 2.0 : 2.8;
      if (eDisabled) ctx2d.setLineDash([8, 6]);
      ctx2d.stroke();
      ctx2d.setLineDash([]);
      if (!eDisabled) {
        for (const tid of ePrev.tauntTargetIds) {
          const u = unitMap.get(tid);
          if (!u) continue;
          const isPrio = prioSet.has(tid);
          ctx2d.strokeStyle = isPrio
            ? `rgba(255, 198, 102, ${(0.94 * alphaScale).toFixed(3)})`
            : `rgba(255, 243, 209, ${(0.78 * alphaScale).toFixed(3)})`;
          ctx2d.lineWidth = isPrio ? 2.4 : 1.7;
          ctx2d.setLineDash([5, 4]);
          ctx2d.beginPath();
          ctx2d.moveTo(u.pos.x, u.pos.y);
          ctx2d.lineTo(hero.pos.x, hero.pos.y);
          ctx2d.stroke();
          ctx2d.setLineDash([]);
          ctx2d.beginPath();
          ctx2d.arc(u.pos.x, u.pos.y, u.radius + (isPrio ? 7 : 4), 0, Math.PI * 2);
          ctx2d.stroke();
        }
      }
      break;
    }
    case 'R': {
      // 千钧封岳：1:1 300 码八角封印岩圈 + 12 级熔金二爆外环 + 定身目标锁定环
      const rPrev = computeIronwallRPreview(hero, latestView.units);
      const rDisabled = !rPrev.canCast || !rPrev.unlocked || rPrev.blockedByControl;
      ctx2d.fillStyle = rDisabled
        ? `rgba(239, 68, 68, ${(0.07 * alphaScale).toFixed(3)})`
        : `rgba(200, 155, 84, ${(0.11 * alphaScale).toFixed(3)})`;
      ctx2d.beginPath();
      ctx2d.arc(hero.pos.x, hero.pos.y, rPrev.radius, 0, Math.PI * 2);
      ctx2d.fill();
      ctx2d.strokeStyle = rDisabled
        ? `rgba(248, 113, 113, ${(0.7 * alphaScale).toFixed(3)})`
        : rPrev.detonatesOnExpire
          ? `rgba(255, 224, 130, ${(0.95 * alphaScale).toFixed(3)})`
          : `rgba(243, 208, 138, ${(0.92 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = rDisabled ? 2.0 : rPrev.detonatesOnExpire ? 3.8 : 3.0;
      if (rDisabled) ctx2d.setLineDash([8, 6]);
      drawRegularPoly(hero.pos.x, hero.pos.y, rPrev.radius, 8, Math.PI / 8);
      ctx2d.stroke();
      ctx2d.setLineDash([]);
      if (!rDisabled) {
        ctx2d.strokeStyle = `rgba(255, 243, 209, ${(0.55 * alphaScale).toFixed(3)})`;
        ctx2d.lineWidth = 1.4;
        ctx2d.beginPath();
        ctx2d.arc(hero.pos.x, hero.pos.y, rPrev.radius * 0.72, 0, Math.PI * 2);
        ctx2d.stroke();
        for (const tid of rPrev.rootTargetIds) {
          const u = unitMap.get(tid);
          if (!u) continue;
          ctx2d.strokeStyle = `rgba(255, 232, 163, ${(0.88 * alphaScale).toFixed(3)})`;
          ctx2d.lineWidth = 2.2;
          drawRegularPoly(u.pos.x, u.pos.y, u.radius + 7, 4, Math.PI / 4);
          ctx2d.stroke();
        }
      }
      break;
    }
  }
  ctx2d.restore();
}

function drawTidebreakerShapePreview(
  hero: UnitState,
  slot: SkillSlot,
  _aimDir: Vec2,
  alphaScale: number,
  isQ2Override?: boolean,
  targetPosOverride?: Vec2,
): void {
  const worldTarget = targetPosOverride ?? screenToWorld(mouseScreen);
  const playBounds = getM0PlayBounds(latestView);
  const tbSnap = heroSystem.getTidebreakerSnapshot(hero.id, hero);
  const showQ2 = isQ2Override ?? tbSnap.q2Ready;
  const unitMap = new Map<EntityId, UnitState>();
  for (const u of latestView.units) {
    if (u.alive) unitMap.set(u.id, u);
  }
  ctx2d.save();
  switch (slot) {
    case 'Q': {
      const qPrev = computeTidebreakerQPreview(
        hero,
        latestView.units,
        showQ2,
        worldTarget,
        latestView.mapWidth,
        latestView.mapHeight,
        playBounds,
      );
      if (qPrev.isQ2) {
        // 二段回潮斩：1:1 145 码环斩 + <35% 血斩杀目标金环高亮（禁放态退化为暗红虚线，不绘命中环）
        const q2Disabled = !qPrev.canCast || qPrev.blockedByControl;
        const execSet = new Set(qPrev.executeTargetIds);
        ctx2d.fillStyle = q2Disabled
          ? `rgba(239, 68, 68, ${(0.07 * alphaScale).toFixed(3)})`
          : `rgba(255, 186, 122, ${(0.16 * alphaScale).toFixed(3)})`;
        ctx2d.beginPath();
        ctx2d.arc(qPrev.startPos.x, qPrev.startPos.y, qPrev.radius, 0, Math.PI * 2);
        ctx2d.fill();
        ctx2d.strokeStyle = q2Disabled
          ? `rgba(248, 113, 113, ${(0.72 * alphaScale).toFixed(3)})`
          : `rgba(255, 243, 209, ${(0.92 * alphaScale).toFixed(3)})`;
        ctx2d.lineWidth = q2Disabled ? 2 : 2.6;
        if (q2Disabled) ctx2d.setLineDash([8, 6]);
        ctx2d.stroke();
        ctx2d.setLineDash([]);
        if (!q2Disabled) {
          for (const tid of qPrev.hitTargetIds) {
            const u = unitMap.get(tid);
            if (!u) continue;
            const isExec = execSet.has(tid);
            ctx2d.strokeStyle = isExec
              ? `rgba(254, 240, 138, ${(0.96 * alphaScale).toFixed(3)})`
              : `rgba(255, 186, 122, ${(0.82 * alphaScale).toFixed(3)})`;
            ctx2d.lineWidth = isExec ? 2.6 : 1.7;
            ctx2d.beginPath();
            ctx2d.arc(u.pos.x, u.pos.y, u.radius + (isExec ? 8 : 5), 0, Math.PI * 2);
            ctx2d.stroke();
          }
        }
      } else {
        // 一段踏浪斩：1:1 动态收放 [80, 250] 码（含 playBounds 钳位与定身态拦截）+ 终点 135 码斩弧
        const dashLen = qPrev.dashDistance;
        const ang =
          dashLen > 1e-4
            ? Math.atan2(qPrev.endPos.y - qPrev.startPos.y, qPrev.endPos.x - qPrev.startPos.x)
            : Math.atan2(qPrev.aimDir.y, qPrev.aimDir.x);
        const isBlocked = !qPrev.canCast || qPrev.blockedByRoot || qPrev.blockedByControl;
        const fillRgb = isBlocked ? '239, 68, 68' : '230, 126, 34';
        const strokeRgb = isBlocked ? '248, 113, 113' : '255, 186, 122';

        if (!targetPosOverride) {
          ctx2d.strokeStyle = `rgba(${strokeRgb}, ${(0.3 * alphaScale).toFixed(3)})`;
          ctx2d.lineWidth = 1.4;
          ctx2d.setLineDash([8, 6]);
          ctx2d.beginPath();
          ctx2d.arc(qPrev.startPos.x, qPrev.startPos.y, TIDEBREAKER_Q_DASH_DISTANCE, 0, Math.PI * 2);
          ctx2d.stroke();
          ctx2d.setLineDash([]);
        }

        ctx2d.save();
        ctx2d.translate(qPrev.startPos.x, qPrev.startPos.y);
        ctx2d.rotate(ang);
        ctx2d.fillStyle = `rgba(${fillRgb}, ${((isBlocked ? 0.08 : 0.14) * alphaScale).toFixed(3)})`;
        ctx2d.fillRect(
          0,
          -TIDEBREAKER_Q_CAPSULE_HALF_WIDTH,
          dashLen,
          TIDEBREAKER_Q_CAPSULE_HALF_WIDTH * 2,
        );
        ctx2d.strokeStyle = `rgba(${strokeRgb}, ${((isBlocked ? 0.72 : 0.9) * alphaScale).toFixed(3)})`;
        ctx2d.lineWidth = 2.2;
        if (isBlocked) ctx2d.setLineDash([8, 6]);
        ctx2d.strokeRect(
          0,
          -TIDEBREAKER_Q_CAPSULE_HALF_WIDTH,
          dashLen,
          TIDEBREAKER_Q_CAPSULE_HALF_WIDTH * 2,
        );
        ctx2d.beginPath();
        ctx2d.arc(dashLen, 0, TIDEBREAKER_Q_END_RADIUS, -Math.PI * 0.55, Math.PI * 0.55);
        ctx2d.stroke();
        ctx2d.setLineDash([]);
        ctx2d.restore();

        if (!isBlocked) {
          for (const tid of qPrev.hitTargetIds) {
            const u = unitMap.get(tid);
            if (!u) continue;
            ctx2d.strokeStyle = `rgba(${strokeRgb}, ${(0.88 * alphaScale).toFixed(3)})`;
            ctx2d.lineWidth = 2;
            ctx2d.beginPath();
            ctx2d.arc(u.pos.x, u.pos.y, u.radius + 6, 0, Math.PI * 2);
            ctx2d.stroke();
          }
        }
      }
      break;
    }
    case 'W': {
      // 饮潮架势（F）：1:1 190 码蓄势反震环 + 命中目标外环（受控/阵亡态暗红虚线，不绘命中环）
      const wPrev = computeTidebreakerWPreview(hero, latestView.units, tbSnap.stanceStoredDamage);
      const wDisabled = !wPrev.canCast || wPrev.blockedByControl;
      ctx2d.fillStyle = wDisabled
        ? `rgba(239, 68, 68, ${(0.07 * alphaScale).toFixed(3)})`
        : `rgba(255, 186, 122, ${(0.11 * alphaScale).toFixed(3)})`;
      ctx2d.beginPath();
      ctx2d.arc(hero.pos.x, hero.pos.y, wPrev.radius, 0, Math.PI * 2);
      ctx2d.fill();
      ctx2d.strokeStyle = wDisabled
        ? `rgba(248, 113, 113, ${(0.72 * alphaScale).toFixed(3)})`
        : `rgba(230, 126, 34, ${(0.92 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = wDisabled ? 2 : 2.5;
      ctx2d.setLineDash(wDisabled ? [8, 6] : [10, 6]);
      ctx2d.stroke();
      ctx2d.setLineDash([]);
      if (!wDisabled) {
        ctx2d.strokeStyle = `rgba(255, 243, 209, ${(0.48 * alphaScale).toFixed(3)})`;
        ctx2d.lineWidth = 1.4;
        ctx2d.beginPath();
        ctx2d.arc(hero.pos.x, hero.pos.y, wPrev.radius * 0.62, 0, Math.PI * 2);
        ctx2d.stroke();
        for (const tid of wPrev.hitTargetIds) {
          const u = unitMap.get(tid);
          if (!u) continue;
          ctx2d.strokeStyle = `rgba(255, 243, 209, ${(0.86 * alphaScale).toFixed(3)})`;
          ctx2d.lineWidth = 2;
          ctx2d.beginPath();
          ctx2d.arc(u.pos.x, u.pos.y, u.radius + 6, 0, Math.PI * 2);
          ctx2d.stroke();
        }
      }
      break;
    }
    case 'E': {
      // 断流锁刃：1:1 380×70 直线穿透锁链 + 精英/攻城/首领拉近落点向量与裂浪印记环
      const ePrev = computeTidebreakerEPreview(
        hero,
        latestView.units,
        worldTarget,
        latestView.mapWidth,
        latestView.mapHeight,
        playBounds,
      );
      const eDisabled = !ePrev.unlocked || ePrev.blockedByControl || !ePrev.canCast;
      const ang = Math.atan2(ePrev.aimDir.y, ePrev.aimDir.x);
      const prioSet = new Set(ePrev.pullAndMarkTargetIds);
      ctx2d.save();
      ctx2d.translate(ePrev.startPos.x, ePrev.startPos.y);
      ctx2d.rotate(ang);
      ctx2d.fillStyle = eDisabled
        ? `rgba(239, 68, 68, ${(0.07 * alphaScale).toFixed(3)})`
        : `rgba(255, 186, 122, ${(0.14 * alphaScale).toFixed(3)})`;
      ctx2d.fillRect(0, -ePrev.halfWidth, ePrev.range, ePrev.halfWidth * 2);
      ctx2d.strokeStyle = eDisabled
        ? `rgba(248, 113, 113, ${(0.72 * alphaScale).toFixed(3)})`
        : `rgba(255, 186, 122, ${(0.9 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = 2;
      if (eDisabled) ctx2d.setLineDash([8, 6]);
      ctx2d.strokeRect(0, -ePrev.halfWidth, ePrev.range, ePrev.halfWidth * 2);
      ctx2d.setLineDash([]);
      ctx2d.restore();

      if (!eDisabled) {
        for (const tid of ePrev.hitTargetIds) {
          const u = unitMap.get(tid);
          if (!u) continue;
          const isPrio = prioSet.has(tid);
          ctx2d.strokeStyle = isPrio
            ? `rgba(254, 240, 138, ${(0.95 * alphaScale).toFixed(3)})`
            : `rgba(255, 186, 122, ${(0.78 * alphaScale).toFixed(3)})`;
          ctx2d.lineWidth = isPrio ? 2.5 : 1.7;
          ctx2d.beginPath();
          ctx2d.arc(u.pos.x, u.pos.y, u.radius + (isPrio ? 8 : 5), 0, Math.PI * 2);
          ctx2d.stroke();
        }
        for (const pull of ePrev.pullPreviews) {
          const pdx = pull.toPos.x - pull.fromPos.x;
          const pdy = pull.toPos.y - pull.fromPos.y;
          const pd = Math.hypot(pdx, pdy);
          if (pd < 6) continue;
          ctx2d.strokeStyle = `rgba(254, 240, 138, ${(0.9 * alphaScale).toFixed(3)})`;
          ctx2d.lineWidth = 2.2;
          ctx2d.setLineDash([5, 4]);
          ctx2d.beginPath();
          ctx2d.moveTo(pull.fromPos.x, pull.fromPos.y);
          ctx2d.lineTo(pull.toPos.x, pull.toPos.y);
          ctx2d.stroke();
          ctx2d.setLineDash([]);
          const pAng = Math.atan2(pdy, pdx);
          ctx2d.save();
          ctx2d.translate(pull.toPos.x, pull.toPos.y);
          ctx2d.rotate(pAng);
          ctx2d.fillStyle = `rgba(254, 240, 138, ${(0.95 * alphaScale).toFixed(3)})`;
          ctx2d.beginPath();
          ctx2d.moveTo(6, 0);
          ctx2d.lineTo(-4, -4);
          ctx2d.lineTo(-4, 4);
          ctx2d.closePath();
          ctx2d.fill();
          ctx2d.restore();
        }
      }
      break;
    }
    case 'R': {
      // 沧海一断：1:1 620×165 宽幅贯路潮刃横扫整条兵线 + 破盾/斩杀锁定环
      const rPrev = computeTidebreakerRPreview(hero, latestView.units, worldTarget);
      const rDisabled = !rPrev.canCast;
      const ang = Math.atan2(rPrev.endPos.y - rPrev.startPos.y, rPrev.endPos.x - rPrev.startPos.x);
      const halfW = TIDEBREAKER_R_HALF_WIDTH;
      ctx2d.save();
      ctx2d.translate(rPrev.startPos.x, rPrev.startPos.y);
      ctx2d.rotate(ang);
      ctx2d.fillStyle = rDisabled
        ? `rgba(239, 68, 68, ${(0.07 * alphaScale).toFixed(3)})`
        : `rgba(230, 126, 34, ${(0.16 * alphaScale).toFixed(3)})`;
      ctx2d.fillRect(0, -halfW, TIDEBREAKER_R_RANGE, halfW * 2);
      ctx2d.strokeStyle = rDisabled
        ? `rgba(248, 113, 113, ${(0.72 * alphaScale).toFixed(3)})`
        : `rgba(255, 186, 122, ${(0.95 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = rDisabled ? 2.2 : 2.8;
      if (rDisabled) ctx2d.setLineDash([8, 6]);
      ctx2d.strokeRect(0, -halfW, TIDEBREAKER_R_RANGE, halfW * 2);
      ctx2d.setLineDash([]);
      if (!rDisabled) {
        ctx2d.strokeStyle = `rgba(255, 243, 209, ${(0.75 * alphaScale).toFixed(3)})`;
        ctx2d.lineWidth = 2;
        for (let d = 110; d < TIDEBREAKER_R_RANGE - 30; d += 120) {
          ctx2d.beginPath();
          ctx2d.moveTo(d - 24, -halfW + 14);
          ctx2d.lineTo(d + 16, 0);
          ctx2d.lineTo(d - 24, halfW - 14);
          ctx2d.stroke();
        }
      }
      ctx2d.restore();

      if (!rDisabled) {
        for (const t of rPrev.targets) {
          const u = unitMap.get(t.unitId);
          if (!u) continue;
          ctx2d.strokeStyle = t.shattersShieldOrDr
            ? `rgba(142, 242, 255, ${(0.95 * alphaScale).toFixed(3)})`
            : t.willKill
              ? `rgba(254, 240, 138, ${(0.95 * alphaScale).toFixed(3)})`
              : `rgba(255, 186, 122, ${(0.82 * alphaScale).toFixed(3)})`;
          ctx2d.lineWidth = t.willKill || t.shattersShieldOrDr ? 2.6 : 1.8;
          ctx2d.beginPath();
          ctx2d.arc(u.pos.x, u.pos.y, u.radius + (t.willKill || t.shattersShieldOrDr ? 8 : 5), 0, Math.PI * 2);
          ctx2d.stroke();
        }
      }
      break;
    }
  }
  ctx2d.restore();
}

function getM0PlayBounds(view: SimWorldView): NightswallowPlayBounds {
  return {
    minX: 462,
    maxX: 738,
    minY: 137,
    maxY: Math.max(160, Math.min(view.mapHeight - 16, 1663)),
  };
}

function drawOverlayPillLabel(
  text: string,
  x: number,
  y: number,
  textColor: string,
  borderColor: string,
): void {
  ctx2d.save();
  ctx2d.font = '800 11px "Segoe UI", "Microsoft YaHei", sans-serif';
  ctx2d.textAlign = 'center';
  ctx2d.textBaseline = 'middle';
  const metrics = ctx2d.measureText(text);
  const padX = 7;
  const pillW = metrics.width + padX * 2;
  const pillH = 18;
  ctx2d.fillStyle = 'rgba(8, 13, 30, 0.92)';
  ctx2d.fillRect(x - pillW * 0.5, y - pillH * 0.5, pillW, pillH);
  ctx2d.strokeStyle = borderColor;
  ctx2d.lineWidth = 1.2;
  ctx2d.strokeRect(x - pillW * 0.5, y - pillH * 0.5, pillW, pillH);
  ctx2d.fillStyle = textColor;
  ctx2d.fillText(text, x, y + 0.5);
  ctx2d.restore();
}

function findNightswallowRTarget(hero: UnitState, worldTarget: Vec2): UnitState | null {
  return resolveNightswallowRTarget(hero, latestView.units, worldTarget) ?? null;
}

function drawNightswallowShapePreview(
  hero: UnitState,
  slot: SkillSlot,
  aimDir: Vec2,
  alphaScale: number,
  targetPosOverride?: Vec2,
): void {
  const worldTarget = targetPosOverride ?? screenToWorld(mouseScreen);
  ctx2d.save();
  switch (slot) {
    case 'Q': {
      const qPreview = computeNightswallowQPreview(hero, latestView.units, worldTarget);
      const qDisabled = !qPreview.canCast;
      const cx = qPreview.aimPoint.x;
      const cy = qPreview.aimPoint.y;
      const qdx = cx - hero.pos.x;
      const qdy = cy - hero.pos.y;
      const qLen = Math.hypot(qdx, qdy);
      const qDir = qLen > 1e-4 ? { x: qdx / qLen, y: qdy / qLen } : aimDir;

      // Faint outer 360px Q reach ring so convergence cast range is crystal clear
      ctx2d.strokeStyle = qDisabled
        ? `rgba(248, 113, 113, ${(0.38 * alphaScale).toFixed(3)})`
        : `rgba(56, 189, 248, ${(0.34 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = 1.4;
      ctx2d.setLineDash([8, 6]);
      ctx2d.beginPath();
      ctx2d.arc(hero.pos.x, hero.pos.y, NIGHTSWALLOW_Q_RANGE, 0, Math.PI * 2);
      ctx2d.stroke();
      ctx2d.setLineDash([]);

      ctx2d.strokeStyle = qDisabled
        ? `rgba(248, 113, 113, ${(0.72 * alphaScale).toFixed(3)})`
        : `rgba(56, 189, 248, ${(0.82 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = 2;
      if (qDisabled) ctx2d.setLineDash([6, 4]);
      ctx2d.beginPath();
      ctx2d.moveTo(hero.pos.x, hero.pos.y);
      ctx2d.quadraticCurveTo(
        (hero.pos.x + cx) * 0.5 - qDir.y * 55,
        (hero.pos.y + cy) * 0.5 + qDir.x * 55,
        cx,
        cy,
      );
      ctx2d.moveTo(hero.pos.x, hero.pos.y);
      ctx2d.quadraticCurveTo(
        (hero.pos.x + cx) * 0.5 + qDir.y * 55,
        (hero.pos.y + cy) * 0.5 - qDir.x * 55,
        cx,
        cy,
      );
      ctx2d.stroke();
      ctx2d.fillStyle = qDisabled
        ? `rgba(239, 68, 68, ${(0.08 * alphaScale).toFixed(3)})`
        : `rgba(56, 189, 248, ${(0.16 * alphaScale).toFixed(3)})`;
      ctx2d.beginPath();
      ctx2d.arc(cx, cy, NIGHTSWALLOW_Q_CONVERGE_RADIUS, 0, Math.PI * 2);
      ctx2d.fill();
      ctx2d.stroke();
      ctx2d.setLineDash([]);

      // 地面层仅在可施放时绘高亮锁定环，避免受控态与顶层红色禁施胶囊视觉打架
      if (qPreview.canCast) {
        if (qPreview.primaryConvergeTargetId !== null) {
          const primary = latestView.units.find((u) => u.id === qPreview.primaryConvergeTargetId);
          if (primary) {
            ctx2d.strokeStyle = `rgba(125, 211, 252, ${(0.95 * alphaScale).toFixed(3)})`;
            ctx2d.lineWidth = 2.4;
            ctx2d.beginPath();
            ctx2d.arc(primary.pos.x, primary.pos.y, primary.radius + 7, 0, Math.PI * 2);
            ctx2d.stroke();
          }
        }
        if (qPreview.secondaryConvergeTargetIds.length > 0) {
          ctx2d.setLineDash([4, 3]);
          ctx2d.strokeStyle = `rgba(148, 163, 184, ${(0.82 * alphaScale).toFixed(3)})`;
          ctx2d.lineWidth = 1.5;
          for (const secId of qPreview.secondaryConvergeTargetIds) {
            const sec = latestView.units.find((u) => u.id === secId);
            if (!sec) continue;
            ctx2d.beginPath();
            ctx2d.arc(sec.pos.x, sec.pos.y, sec.radius + 5, 0, Math.PI * 2);
            ctx2d.stroke();
          }
          ctx2d.setLineDash([]);
        }
        if (qPreview.corridorTargetIds.length > 0) {
          ctx2d.setLineDash([2, 3]);
          ctx2d.strokeStyle = `rgba(56, 189, 248, ${(0.72 * alphaScale).toFixed(3)})`;
          ctx2d.lineWidth = 1.4;
          for (const corId of qPreview.corridorTargetIds) {
            const cor = latestView.units.find((u) => u.id === corId);
            if (!cor) continue;
            ctx2d.beginPath();
            ctx2d.arc(cor.pos.x, cor.pos.y, cor.radius + 4, 0, Math.PI * 2);
            ctx2d.stroke();
          }
          ctx2d.setLineDash([]);
        }
      }
      break;
    }
    case 'W': {
      const wPreview = computeNightswallowWBlinkPreview(
        hero,
        worldTarget,
        latestView.units,
        hero.magicPen ?? 0,
        latestView.mapWidth,
        latestView.mapHeight,
        undefined,
        getM0PlayBounds(latestView),
      );
      const { blinkDest } = wPreview;
      const wDisabled = !wPreview.canCast;
      // Outer 320px W blink range ring
      ctx2d.strokeStyle = wDisabled
        ? `rgba(248, 113, 113, ${(0.36 * alphaScale).toFixed(3)})`
        : `rgba(56, 189, 248, ${(0.45 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = 1.6;
      ctx2d.setLineDash([8, 6]);
      ctx2d.beginPath();
      ctx2d.arc(hero.pos.x, hero.pos.y, NIGHTSWALLOW_W_RANGE, 0, Math.PI * 2);
      ctx2d.stroke();
      // Dashed trajectory to exact player-aimed blink destination (zero auto-snap)
      ctx2d.strokeStyle = wDisabled
        ? `rgba(248, 113, 113, ${(0.68 * alphaScale).toFixed(3)})`
        : `rgba(165, 243, 252, ${(0.92 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = wDisabled ? 2 : 2.6;
      ctx2d.setLineDash([7, 5]);
      ctx2d.beginPath();
      ctx2d.moveTo(hero.pos.x, hero.pos.y);
      ctx2d.lineTo(blinkDest.x, blinkDest.y);
      ctx2d.stroke();
      ctx2d.setLineDash([]);
      // Explicit blink landing ring + 90px backstab/mark strike zone (muted red outline when disabled)
      if (!wDisabled) {
        ctx2d.fillStyle = wPreview.triggersBurst
          ? `rgba(242, 184, 75, ${(0.14 * alphaScale).toFixed(3)})`
          : `rgba(56, 189, 248, ${(0.12 * alphaScale).toFixed(3)})`;
        ctx2d.beginPath();
        ctx2d.arc(blinkDest.x, blinkDest.y, NIGHTSWALLOW_W_STRIKE_RADIUS, 0, Math.PI * 2);
        ctx2d.fill();
        ctx2d.strokeStyle = wPreview.triggersBurst
          ? `rgba(242, 184, 75, ${(0.82 * alphaScale).toFixed(3)})`
          : `rgba(56, 189, 248, ${(0.7 * alphaScale).toFixed(3)})`;
        ctx2d.lineWidth = 1.8;
        ctx2d.stroke();
      }
      ctx2d.fillStyle = wDisabled
        ? `rgba(239, 68, 68, ${(0.08 * alphaScale).toFixed(3)})`
        : `rgba(165, 243, 252, ${(0.28 * alphaScale).toFixed(3)})`;
      ctx2d.beginPath();
      ctx2d.arc(blinkDest.x, blinkDest.y, hero.radius + 4, 0, Math.PI * 2);
      ctx2d.fill();
      ctx2d.strokeStyle = wDisabled
        ? `rgba(248, 113, 113, ${(0.72 * alphaScale).toFixed(3)})`
        : `rgba(255, 243, 209, ${(0.94 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = wDisabled ? 1.8 : 2.2;
      if (wDisabled) ctx2d.setLineDash([6, 4]);
      ctx2d.stroke();
      ctx2d.setLineDash([]);
      break;
    }
    case 'E': {
      const ePreview = computeNightswallowEPreview(hero, latestView.units);
      const eDisabled = !ePreview.canCast;
      const prioritySet = new Set(ePreview.priorityInterruptTargetIds);
      ctx2d.fillStyle = eDisabled
        ? `rgba(239, 68, 68, ${(0.07 * alphaScale).toFixed(3)})`
        : `rgba(56, 189, 248, ${(0.12 * alphaScale).toFixed(3)})`;
      ctx2d.beginPath();
      ctx2d.arc(hero.pos.x, hero.pos.y, NIGHTSWALLOW_E_RADIUS, 0, Math.PI * 2);
      ctx2d.fill();
      ctx2d.strokeStyle = eDisabled
        ? `rgba(248, 113, 113, ${(0.72 * alphaScale).toFixed(3)})`
        : prioritySet.size > 0
          ? `rgba(242, 184, 75, ${(0.94 * alphaScale).toFixed(3)})`
          : `rgba(165, 243, 252, ${(0.92 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = eDisabled ? 2.0 : 2.5;
      ctx2d.setLineDash([8, 5]);
      ctx2d.stroke();
      ctx2d.setLineDash([]);

      if (ePreview.canCast) {
        for (const targetId of ePreview.affectedTargetIds) {
          const enemy = latestView.units.find((u) => u.id === targetId && u.alive);
          if (!enemy) continue;
          if (prioritySet.has(targetId)) {
            ctx2d.strokeStyle = `rgba(242, 184, 75, ${(0.96 * alphaScale).toFixed(3)})`;
            ctx2d.lineWidth = 2.4;
            drawRegularPoly(enemy.pos.x, enemy.pos.y, enemy.radius + 9, 4, Math.PI / 4);
            ctx2d.stroke();
          } else {
            ctx2d.strokeStyle = `rgba(165, 243, 252, ${(0.82 * alphaScale).toFixed(3)})`;
            ctx2d.lineWidth = 1.6;
            ctx2d.beginPath();
            ctx2d.arc(enemy.pos.x, enemy.pos.y, enemy.radius + 5, 0, Math.PI * 2);
            ctx2d.stroke();
          }
        }
      }
      break;
    }
    case 'R': {
      // 孤燕绝影：明确标出 380 码锁定范围（未解锁/受控时统一切换警示红虚环）
      const rControlLocked = hero.statuses.some(
        (s) => (s.kind === 'stun' || s.kind === 'silence') && s.remainingTicks > 0,
      );
      const rDisabled = !hero.alive || hero.hp <= 0 || (hero.level ?? 1) < 6 || rControlLocked;
      ctx2d.fillStyle = rDisabled
        ? `rgba(239, 68, 68, ${(0.06 * alphaScale).toFixed(3)})`
        : `rgba(56, 189, 248, ${(0.06 * alphaScale).toFixed(3)})`;
      ctx2d.beginPath();
      ctx2d.arc(hero.pos.x, hero.pos.y, NIGHTSWALLOW_R_RANGE, 0, Math.PI * 2);
      ctx2d.fill();
      ctx2d.strokeStyle = rDisabled
        ? `rgba(248, 113, 113, ${(0.72 * alphaScale).toFixed(3)})`
        : `rgba(56, 189, 248, ${(0.85 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = 2.2;
      ctx2d.setLineDash([10, 6]);
      ctx2d.stroke();
      ctx2d.setLineDash([]);
      break;
    }
  }
  ctx2d.restore();
}

function drawStarsparkShapePreview(
  hero: UnitState,
  slot: SkillSlot,
  _aimDir: Vec2,
  alphaScale: number,
  targetPosOverride?: Vec2,
): void {
  const worldTarget = targetPosOverride ?? screenToWorld(mouseScreen);
  const ssSnap = heroSystem.getStarsparkSnapshot(hero.id, latestView.tick);
  const unitMap = new Map<EntityId, UnitState>();
  for (const u of latestView.units) {
    if (u.alive) unitMap.set(u.id, u);
  }
  ctx2d.save();
  switch (slot) {
    case 'Q': {
      const qPreview = computeStarsparkQPreview(
        hero,
        latestView.units,
        worldTarget,
        latestView.mapWidth,
        latestView.mapHeight,
        ssSnap.burnStacksByTarget,
      );
      const qDisabled = !qPreview.canCast || qPreview.blockedByControl;
      // Faint 380px cast reach ring around Starspark
      ctx2d.strokeStyle = qDisabled
        ? `rgba(248, 113, 113, ${(0.32 * alphaScale).toFixed(3)})`
        : `rgba(245, 196, 67, ${(0.36 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = 1.4;
      ctx2d.setLineDash([8, 6]);
      ctx2d.beginPath();
      ctx2d.arc(hero.pos.x, hero.pos.y, STARSPARK_Q_RANGE, 0, Math.PI * 2);
      ctx2d.stroke();
      ctx2d.setLineDash([]);

      const { center, effectiveRadius, willExpand } = qPreview;
      if (qDisabled) {
        ctx2d.fillStyle = `rgba(239, 68, 68, ${(0.07 * alphaScale).toFixed(3)})`;
        ctx2d.beginPath();
        ctx2d.arc(center.x, center.y, STARSPARK_Q_BASE_RADIUS, 0, Math.PI * 2);
        ctx2d.fill();
        ctx2d.strokeStyle = `rgba(248, 113, 113, ${(0.72 * alphaScale).toFixed(3)})`;
        ctx2d.lineWidth = 2;
        ctx2d.setLineDash([8, 6]);
        ctx2d.stroke();
        ctx2d.setLineDash([]);
      } else if (willExpand) {
        ctx2d.fillStyle = `rgba(254, 240, 138, ${(0.14 * alphaScale).toFixed(3)})`;
        ctx2d.beginPath();
        ctx2d.arc(center.x, center.y, effectiveRadius, 0, Math.PI * 2);
        ctx2d.fill();
        ctx2d.strokeStyle = `rgba(254, 240, 138, ${(0.95 * alphaScale).toFixed(3)})`;
        ctx2d.lineWidth = 2.6;
        ctx2d.stroke();
        ctx2d.strokeStyle = `rgba(245, 196, 67, ${(0.58 * alphaScale).toFixed(3)})`;
        ctx2d.lineWidth = 1.4;
        ctx2d.setLineDash([6, 5]);
        ctx2d.beginPath();
        ctx2d.arc(center.x, center.y, STARSPARK_Q_BASE_RADIUS, 0, Math.PI * 2);
        ctx2d.stroke();
        ctx2d.setLineDash([]);
      } else {
        ctx2d.fillStyle = `rgba(245, 196, 67, ${(0.15 * alphaScale).toFixed(3)})`;
        ctx2d.beginPath();
        ctx2d.arc(center.x, center.y, STARSPARK_Q_BASE_RADIUS, 0, Math.PI * 2);
        ctx2d.fill();
        ctx2d.strokeStyle = `rgba(254, 240, 138, ${(0.9 * alphaScale).toFixed(3)})`;
        ctx2d.lineWidth = 2.2;
        ctx2d.stroke();
      }
      break;
    }
    case 'W': {
      // 炽焰星轨（F）：1:1 400×120 焦土走廊（直接传入 worldTarget，与顶层胶囊、调试桥接及实算 1:1 对齐）
      const wPrev = computeStarsparkWPreview(
        hero,
        latestView.units,
        worldTarget,
        latestView.mapWidth,
        latestView.mapHeight,
        ssSnap.burnStacksByTarget,
      );
      const wDisabled = !wPrev.canCast || wPrev.blockedByControl;
      const trailLen = Math.hypot(
        wPrev.endPos.x - wPrev.startPos.x,
        wPrev.endPos.y - wPrev.startPos.y,
      );
      const ang =
        trailLen > 1e-4
          ? Math.atan2(wPrev.endPos.y - wPrev.startPos.y, wPrev.endPos.x - wPrev.startPos.x)
          : Math.atan2(wPrev.aimDir.y, wPrev.aimDir.x);
      ctx2d.save();
      ctx2d.translate(wPrev.startPos.x, wPrev.startPos.y);
      ctx2d.rotate(ang);
      ctx2d.fillStyle = wDisabled
        ? `rgba(239, 68, 68, ${(0.07 * alphaScale).toFixed(3)})`
        : `rgba(245, 196, 67, ${(0.14 * alphaScale).toFixed(3)})`;
      ctx2d.fillRect(0, -wPrev.halfWidth, trailLen, wPrev.halfWidth * 2);
      ctx2d.strokeStyle = wDisabled
        ? `rgba(248, 113, 113, ${(0.72 * alphaScale).toFixed(3)})`
        : `rgba(254, 240, 138, ${(0.9 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = wDisabled ? 2 : 2.2;
      if (wDisabled) ctx2d.setLineDash([8, 6]);
      ctx2d.strokeRect(0, -wPrev.halfWidth, trailLen, wPrev.halfWidth * 2);
      ctx2d.setLineDash([]);
      ctx2d.restore();

      if (!wDisabled) {
        const maxBurnSet = new Set(wPrev.willReachMaxBurnTargetIds);
        for (const tid of wPrev.hitTargetIds) {
          const enemy = unitMap.get(tid);
          if (!enemy) continue;
          const hitsMax = maxBurnSet.has(tid);
          ctx2d.strokeStyle = hitsMax
            ? `rgba(254, 240, 138, ${(0.96 * alphaScale).toFixed(3)})`
            : `rgba(245, 196, 67, ${(0.82 * alphaScale).toFixed(3)})`;
          ctx2d.lineWidth = hitsMax ? 2.4 : 1.7;
          ctx2d.beginPath();
          ctx2d.arc(enemy.pos.x, enemy.pos.y, enemy.radius + (hitsMax ? 7 : 5), 0, Math.PI * 2);
          ctx2d.stroke();
        }
      }
      break;
    }
    case 'E': {
      // 聚星折跃：1:1 360 码施法圈 + 165 码引力星涡 + 拉怪虚线落点箭头
      const ePrev = computeStarsparkEPreview(
        hero,
        latestView.units,
        worldTarget,
        latestView.mapWidth,
        latestView.mapHeight,
        getM0PlayBounds(latestView),
        ssSnap.burnStacksByTarget,
      );
      const eDisabled = !ePrev.unlocked || ePrev.blockedByControl || !ePrev.canCast;
      ctx2d.strokeStyle = eDisabled
        ? `rgba(248, 113, 113, ${(0.32 * alphaScale).toFixed(3)})`
        : `rgba(245, 196, 67, ${(0.34 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = 1.4;
      ctx2d.setLineDash([8, 6]);
      ctx2d.beginPath();
      ctx2d.arc(hero.pos.x, hero.pos.y, ePrev.range, 0, Math.PI * 2);
      ctx2d.stroke();
      ctx2d.setLineDash([]);

      ctx2d.fillStyle = eDisabled
        ? `rgba(239, 68, 68, ${(0.07 * alphaScale).toFixed(3)})`
        : `rgba(245, 196, 67, ${(0.12 * alphaScale).toFixed(3)})`;
      ctx2d.beginPath();
      ctx2d.arc(ePrev.center.x, ePrev.center.y, ePrev.radius, 0, Math.PI * 2);
      ctx2d.fill();
      ctx2d.strokeStyle = eDisabled
        ? `rgba(248, 113, 113, ${(0.72 * alphaScale).toFixed(3)})`
        : `rgba(254, 240, 138, ${(0.92 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = 2.2;
      ctx2d.setLineDash(eDisabled ? [8, 6] : [7, 5]);
      ctx2d.stroke();
      ctx2d.setLineDash([]);

      if (!eDisabled) {
        for (const pull of ePrev.pullPreviews) {
          const pdx = pull.toPos.x - pull.fromPos.x;
          const pdy = pull.toPos.y - pull.fromPos.y;
          if (Math.hypot(pdx, pdy) < 6) continue;
          ctx2d.strokeStyle = `rgba(254, 240, 138, ${(0.84 * alphaScale).toFixed(3)})`;
          ctx2d.lineWidth = 2;
          ctx2d.setLineDash([5, 4]);
          ctx2d.beginPath();
          ctx2d.moveTo(pull.fromPos.x, pull.fromPos.y);
          ctx2d.lineTo(pull.toPos.x, pull.toPos.y);
          ctx2d.stroke();
          ctx2d.setLineDash([]);
          const pAng = Math.atan2(pdy, pdx);
          ctx2d.save();
          ctx2d.translate(pull.toPos.x, pull.toPos.y);
          ctx2d.rotate(pAng);
          ctx2d.fillStyle = `rgba(255, 243, 209, ${(0.94 * alphaScale).toFixed(3)})`;
          ctx2d.beginPath();
          ctx2d.moveTo(5, 0);
          ctx2d.lineTo(-4, -3.5);
          ctx2d.lineTo(-4, 3.5);
          ctx2d.closePath();
          ctx2d.fill();
          ctx2d.restore();
        }
      }
      break;
    }
    case 'R': {
      // 陨星天坠：1:1 460 码施法圈 + 210 码主陨星 + 12 级 3 颗确定性小星陨（0°/120°/240°）
      const rPrev = computeStarsparkRPreview(
        hero,
        latestView.units,
        worldTarget,
        latestView.mapWidth,
        latestView.mapHeight,
        ssSnap.burnStacksByTarget,
      );
      const rDisabled = !rPrev.unlocked || rPrev.blockedByControl || !rPrev.canCast;
      ctx2d.strokeStyle = rDisabled
        ? `rgba(248, 113, 113, ${(0.32 * alphaScale).toFixed(3)})`
        : `rgba(245, 196, 67, ${(0.34 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = 1.4;
      ctx2d.setLineDash([8, 6]);
      ctx2d.beginPath();
      ctx2d.arc(hero.pos.x, hero.pos.y, rPrev.range, 0, Math.PI * 2);
      ctx2d.stroke();
      ctx2d.setLineDash([]);

      // Lv12 3 deterministic mini-meteors drawn first beneath primary impact (active castable state only)
      if (!rDisabled) {
        for (const mini of rPrev.miniMeteors) {
          ctx2d.fillStyle = `rgba(254, 240, 138, ${(0.08 * alphaScale).toFixed(3)})`;
          ctx2d.beginPath();
          ctx2d.arc(mini.pos.x, mini.pos.y, mini.radius, 0, Math.PI * 2);
          ctx2d.fill();
          ctx2d.strokeStyle = `rgba(254, 240, 138, ${(0.78 * alphaScale).toFixed(3)})`;
          ctx2d.lineWidth = 1.8;
          ctx2d.setLineDash([6, 5]);
          ctx2d.stroke();
          ctx2d.setLineDash([]);
        }
      }

      ctx2d.fillStyle = rDisabled
        ? `rgba(239, 68, 68, ${(0.07 * alphaScale).toFixed(3)})`
        : `rgba(245, 196, 67, ${(0.16 * alphaScale).toFixed(3)})`;
      ctx2d.beginPath();
      ctx2d.arc(rPrev.center.x, rPrev.center.y, rPrev.primaryRadius, 0, Math.PI * 2);
      ctx2d.fill();
      ctx2d.strokeStyle = rDisabled
        ? `rgba(248, 113, 113, ${(0.72 * alphaScale).toFixed(3)})`
        : `rgba(255, 243, 209, ${(0.95 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = rDisabled ? 2.2 : 3;
      if (rDisabled) ctx2d.setLineDash([8, 6]);
      ctx2d.stroke();
      ctx2d.setLineDash([]);

      if (!rDisabled) {
        drawFourPointStar(rPrev.center.x, rPrev.center.y, 28, 12, elapsedTime);
        ctx2d.stroke();

        const primedSet = new Set(rPrev.chainPrimedTargetIds);
        for (const tid of rPrev.totalUniqueHitTargetIds) {
          const enemy = unitMap.get(tid);
          if (!enemy) continue;
          const isPrimed = primedSet.has(tid);
          ctx2d.strokeStyle = isPrimed
            ? `rgba(255, 243, 176, ${(0.95 * alphaScale).toFixed(3)})`
            : `rgba(245, 196, 67, ${(0.82 * alphaScale).toFixed(3)})`;
          ctx2d.lineWidth = isPrimed ? 2.4 : 1.7;
          drawRegularPoly(enemy.pos.x, enemy.pos.y, enemy.radius + (isPrimed ? 8 : 5), 4, Math.PI / 4);
          ctx2d.stroke();
        }
      }
      break;
    }
  }
  ctx2d.restore();
}

function drawLanternkeeperShapePreview(
  hero: UnitState,
  slot: SkillSlot,
  aimDir: Vec2,
  alphaScale: number,
  targetPosOverride?: Vec2,
): void {
  const worldTarget = targetPosOverride ?? screenToWorld(mouseScreen);
  ctx2d.save();
  switch (slot) {
    case 'Q': {
      const qPrev = computeLanternkeeperQPreview(
        hero,
        latestView.units,
        worldTarget,
        latestView.mapWidth,
        latestView.mapHeight,
      );
      const qDisabled = !qPrev.canCast || qPrev.blockedByControl;
      const { x: cx, y: cy } = qPrev.aimPoint;
      // Faint 380px Q throw reach ring
      ctx2d.strokeStyle = qDisabled
        ? `rgba(248, 113, 113, ${(0.32 * alphaScale).toFixed(3)})`
        : `rgba(255, 243, 176, ${(0.34 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = 1.4;
      ctx2d.setLineDash([8, 6]);
      ctx2d.beginPath();
      ctx2d.arc(hero.pos.x, hero.pos.y, LANTERNKEEPER_Q_RANGE, 0, Math.PI * 2);
      ctx2d.stroke();
      ctx2d.setLineDash([]);

      ctx2d.fillStyle = qDisabled
        ? `rgba(239, 68, 68, ${(0.07 * alphaScale).toFixed(3)})`
        : `rgba(255, 243, 176, ${(0.14 * alphaScale).toFixed(3)})`;
      ctx2d.beginPath();
      ctx2d.arc(cx, cy, LANTERNKEEPER_Q_RADIUS, 0, Math.PI * 2);
      ctx2d.fill();
      ctx2d.strokeStyle = qDisabled
        ? `rgba(248, 113, 113, ${(0.72 * alphaScale).toFixed(3)})`
        : `rgba(253, 186, 116, ${(0.92 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = qDisabled ? 2 : 2.4;
      if (qDisabled) ctx2d.setLineDash([8, 6]);
      ctx2d.stroke();
      ctx2d.setLineDash([]);

      if (!qDisabled) {
        const critSet = new Set(qPrev.criticalAllyTargetIds);
        for (const allyId of qPrev.allyTargetIds) {
          const ally = latestView.units.find((u) => u.id === allyId && u.alive);
          if (!ally) continue;
          ctx2d.strokeStyle = critSet.has(allyId)
            ? `rgba(74, 222, 128, ${(0.96 * alphaScale).toFixed(3)})`
            : `rgba(167, 243, 208, ${(0.76 * alphaScale).toFixed(3)})`;
          ctx2d.lineWidth = critSet.has(allyId) ? 2.6 : 1.7;
          ctx2d.beginPath();
          ctx2d.arc(ally.pos.x, ally.pos.y, ally.radius + (critSet.has(allyId) ? 9 : 6), 0, Math.PI * 2);
          ctx2d.stroke();
        }
        for (const enemyId of qPrev.enemyTargetIds) {
          const enemy = latestView.units.find((u) => u.id === enemyId && u.alive);
          if (!enemy) continue;
          ctx2d.strokeStyle = `rgba(253, 186, 116, ${(0.78 * alphaScale).toFixed(3)})`;
          ctx2d.lineWidth = 1.6;
          ctx2d.setLineDash([4, 3]);
          ctx2d.beginPath();
          ctx2d.arc(enemy.pos.x, enemy.pos.y, enemy.radius + 5, 0, Math.PI * 2);
          ctx2d.stroke();
          ctx2d.setLineDash([]);
        }
      }
      break;
    }
    case 'W': {
      const wPreview = computeLanternkeeperWPreview(hero, latestView.units, worldTarget);
      const wDisabled = !wPreview.canCast || wPreview.blockedByControl;
      ctx2d.strokeStyle = wDisabled
        ? `rgba(248, 113, 113, ${(0.68 * alphaScale).toFixed(3)})`
        : `rgba(255, 243, 176, ${(0.72 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = 2;
      ctx2d.setLineDash([8, 6]);
      ctx2d.beginPath();
      ctx2d.arc(hero.pos.x, hero.pos.y, LANTERNKEEPER_W_RANGE, 0, Math.PI * 2);
      ctx2d.stroke();
      ctx2d.setLineDash([]);
      if (!wDisabled) {
        const wTarget = latestView.units.find((u) => u.id === wPreview.targetId && u.alive);
        if (wTarget) {
          const isTower = wPreview.targetKind === 'tower';
          ctx2d.strokeStyle = isTower
            ? `rgba(253, 186, 116, ${(0.96 * alphaScale).toFixed(3)})`
            : `rgba(142, 242, 255, ${(0.92 * alphaScale).toFixed(3)})`;
          ctx2d.lineWidth = 3;
          if (wTarget.id !== hero.id) {
            ctx2d.beginPath();
            ctx2d.moveTo(hero.pos.x, hero.pos.y);
            ctx2d.lineTo(wTarget.pos.x, wTarget.pos.y);
            ctx2d.stroke();
          }
          drawRegularPoly(wTarget.pos.x, wTarget.pos.y, wTarget.radius + 14, 6, elapsedTime);
          ctx2d.stroke();
        }
      }
      break;
    }
    case 'E': {
      const ePrev = computeLanternkeeperEPreview(
        hero,
        latestView.units,
        worldTarget,
        latestView.mapWidth,
        latestView.mapHeight,
      );
      const eDisabled = !ePrev.unlocked || ePrev.blockedByControl || !ePrev.canCast;
      const eGeom = computeClampedCorridorGeom(ePrev.start, ePrev.end, aimDir);
      const halfW = LANTERNKEEPER_E_HALF_WIDTH;
      ctx2d.save();
      ctx2d.translate(eGeom.origin.x, eGeom.origin.y);
      ctx2d.rotate(eGeom.angle);
      ctx2d.beginPath();
      ctx2d.arc(0, 0, halfW, Math.PI / 2, -Math.PI / 2, false);
      ctx2d.arc(eGeom.length, 0, halfW, -Math.PI / 2, Math.PI / 2, false);
      ctx2d.closePath();
      ctx2d.fillStyle = eDisabled
        ? `rgba(239, 68, 68, ${(0.07 * alphaScale).toFixed(3)})`
        : `rgba(255, 243, 176, ${(0.12 * alphaScale).toFixed(3)})`;
      ctx2d.fill();
      ctx2d.strokeStyle = eDisabled
        ? `rgba(248, 113, 113, ${(0.72 * alphaScale).toFixed(3)})`
        : `rgba(253, 186, 116, ${(0.9 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = eDisabled ? 2 : 2.2;
      if (eDisabled) ctx2d.setLineDash([8, 6]);
      ctx2d.stroke();
      ctx2d.setLineDash([]);
      ctx2d.restore();

      if (!eDisabled) {
        const intSet = new Set(ePrev.interruptibleEnemyIds);
        for (const allyId of ePrev.allyTargetIds) {
          const ally = latestView.units.find((u) => u.id === allyId && u.alive);
          if (!ally || ally.id === hero.id) continue;
          ctx2d.strokeStyle = `rgba(74, 222, 128, ${(0.88 * alphaScale).toFixed(3)})`;
          ctx2d.lineWidth = 2.1;
          ctx2d.beginPath();
          ctx2d.arc(ally.pos.x, ally.pos.y, ally.radius + 7, 0, Math.PI * 2);
          ctx2d.stroke();
        }
        for (const enemyId of ePrev.enemyTargetIds) {
          const enemy = latestView.units.find((u) => u.id === enemyId && u.alive);
          if (!enemy) continue;
          ctx2d.strokeStyle = intSet.has(enemyId)
            ? `rgba(242, 184, 75, ${(0.94 * alphaScale).toFixed(3)})`
            : `rgba(253, 186, 116, ${(0.76 * alphaScale).toFixed(3)})`;
          ctx2d.lineWidth = intSet.has(enemyId) ? 2.2 : 1.5;
          ctx2d.beginPath();
          ctx2d.arc(enemy.pos.x, enemy.pos.y, enemy.radius + 5, 0, Math.PI * 2);
          ctx2d.stroke();
        }
      }
      break;
    }
    case 'R': {
      const rPrev = computeLanternkeeperRPreview(hero, latestView.units);
      const rDisabled = !rPrev.unlocked || rPrev.blockedByControl || !rPrev.canCast;
      ctx2d.fillStyle = rDisabled
        ? `rgba(239, 68, 68, ${(0.07 * alphaScale).toFixed(3)})`
        : `rgba(255, 243, 176, ${(0.09 * alphaScale).toFixed(3)})`;
      ctx2d.beginPath();
      ctx2d.arc(hero.pos.x, hero.pos.y, LANTERNKEEPER_R_TOWER_RADIUS, 0, Math.PI * 2);
      ctx2d.fill();
      ctx2d.strokeStyle = rDisabled
        ? `rgba(248, 113, 113, ${(0.72 * alphaScale).toFixed(3)})`
        : `rgba(255, 243, 176, ${(0.88 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = rDisabled ? 2.2 : 2.6;
      ctx2d.setLineDash(rDisabled ? [8, 6] : [10, 6]);
      ctx2d.stroke();
      ctx2d.setLineDash([]);

      if (!rDisabled) {
        // Shimmering global sanctuary tethers & halos to every living allied hero
        const critSet = new Set(rPrev.criticalAllyHeroIds);
        for (const allyId of rPrev.allyHeroIds) {
          const ally = latestView.units.find((u) => u.id === allyId && u.alive);
          if (!ally) continue;
          const isCrit = critSet.has(allyId);
          if (ally.id !== hero.id) {
            ctx2d.strokeStyle = isCrit
              ? `rgba(255, 243, 176, ${(0.95 * alphaScale).toFixed(3)})`
              : `rgba(253, 186, 116, ${(0.72 * alphaScale).toFixed(3)})`;
            ctx2d.lineWidth = isCrit ? 2.8 : 1.9;
            ctx2d.setLineDash([8, 5]);
            ctx2d.beginPath();
            ctx2d.moveTo(hero.pos.x, hero.pos.y);
            ctx2d.lineTo(ally.pos.x, ally.pos.y);
            ctx2d.stroke();
            ctx2d.setLineDash([]);
          }
          ctx2d.strokeStyle = isCrit
            ? `rgba(255, 243, 176, ${(0.98 * alphaScale).toFixed(3)})`
            : `rgba(253, 186, 116, ${(0.85 * alphaScale).toFixed(3)})`;
          ctx2d.lineWidth = isCrit ? 3 : 2.2;
          drawRegularPoly(ally.pos.x, ally.pos.y, ally.radius + (isCrit ? 15 : 12), 8, elapsedTime * 0.9);
          ctx2d.stroke();
        }
        for (const towerId of rPrev.fortifiedTowerIds) {
          const tower = latestView.units.find((u) => u.id === towerId && u.alive);
          if (!tower) continue;
          ctx2d.strokeStyle = `rgba(253, 186, 116, ${(0.95 * alphaScale).toFixed(3)})`;
          ctx2d.lineWidth = 2.8;
          drawRegularPoly(tower.pos.x, tower.pos.y, tower.radius + 15, 6, -elapsedTime * 0.7);
          ctx2d.stroke();
        }
      }
      break;
    }
  }
  ctx2d.restore();
}

/**
 * 夜燕可预判位移与斩杀线顶层叠加层（绘制在单位之上避免被敌兵遮挡文字）：
 * 1) 敌军血条常驻 R 斩杀线刻度 + 真实可施放可斩杀锁环；
 * 2) 悬停 F 时绘制零磁吸手动落点顶层胶囊标注与 90 码背刺/印记命中目标高亮；
 * 3) 悬停 R 时绘制 80 码手动鼠标准星锁敌圈（未指中目标时明确提示非自动瞄准，指中目标时绘制 R 位移落点与定身提示）。
 */
function drawNightswallowExecuteOverlay(view: SimWorldView, hero: UnitState): void {
  if (!hero.alive || hero.heroId !== 'nightswallow') {
    return;
  }
  const worldTarget = screenToWorld(mouseScreen);
  const playBounds = getM0PlayBounds(view);

  // 0) Top-layer F「掠影步」manual blink label & eligible backstab/mark victim highlight (works from Lv.1!)
  if (hoveredSkill === 'W') {
    const wPreview = computeNightswallowWBlinkPreview(
      hero,
      worldTarget,
      view.units,
      hero.magicPen ?? 0,
      view.mapWidth,
      view.mapHeight,
      undefined,
      playBounds,
    );
    if (wPreview.strikeTargetId !== null) {
      const victim = view.units.find((u) => u.id === wPreview.strikeTargetId && u.alive);
      if (victim) {
        ctx2d.save();
        if (wPreview.burstReason === 'backstab') {
          // Draw exact rear backstab cone (±acos(|threshold|)) behind victim so backstab geometry feels tactile
          const backCenter = victim.facing + Math.PI;
          const halfArc = Math.acos(-NIGHTSWALLOW_W_BACKSTAB_DOT_THRESHOLD);
          ctx2d.fillStyle = wPreview.canKillForReset
            ? 'rgba(242, 184, 75, 0.16)'
            : 'rgba(165, 243, 252, 0.16)';
          ctx2d.beginPath();
          ctx2d.moveTo(victim.pos.x, victim.pos.y);
          ctx2d.arc(
            victim.pos.x,
            victim.pos.y,
            victim.radius + 26,
            backCenter - halfArc,
            backCenter + halfArc,
          );
          ctx2d.closePath();
          ctx2d.fill();
        }
        ctx2d.strokeStyle = wPreview.canKillForReset ? COLOR_AMBER_GOLD : '#a5f3fc';
        ctx2d.lineWidth = 2.4;
        drawRegularPoly(victim.pos.x, victim.pos.y, victim.radius + 9, 4, Math.PI / 4);
        ctx2d.stroke();
        ctx2d.restore();
      }
    }
    const burstTag = wPreview.burstReason === 'mark' ? '印记爆发' : '背刺爆发';
    const wLabel = wPreview.blockedByRoot
      ? 'F 定身无法瞬步'
      : !wPreview.canCast
        ? 'F 受控无法瞬步'
        : wPreview.canKillForReset
          ? `F 落点 · 击杀重置F (${Math.round(wPreview.totalExpectedDamage)})`
          : wPreview.triggersBurst
            ? `F 落点 · ${burstTag} (${Math.round(wPreview.totalExpectedDamage)})`
            : 'F 手动位移落点';
    const pillColor = !wPreview.canCast
      ? '#fca5a5'
      : wPreview.canKillForReset
        ? COLOR_AMBER_GOLD
        : '#a5f3fc';
    const borderColor = !wPreview.canCast
      ? 'rgba(239, 68, 68, 0.92)'
      : wPreview.canKillForReset
        ? 'rgba(242, 184, 75, 0.85)'
        : 'rgba(56, 189, 248, 0.85)';
    drawOverlayPillLabel(
      wLabel,
      wPreview.blinkDest.x,
      wPreview.blinkDest.y - hero.radius - 16,
      pillColor,
      borderColor,
    );
  }

  // 0b) Top-layer Q convergence & blade-corridor target pills (unlocked at Lv.1; drawn above unit HP bars,
  //     clumped secondary/corridor counts aggregated into single clean pills to prevent dense-wave overlap)
  if (hoveredSkill === 'Q') {
    const qPreview = computeNightswallowQPreview(hero, view.units, worldTarget);
    if (qPreview.blockedByControl) {
      drawOverlayPillLabel(
        '受控中 · 无法施放',
        hero.pos.x,
        hero.pos.y - hero.radius - 30,
        '#fca5a5',
        'rgba(239, 68, 68, 0.92)',
      );
    } else {
      if (qPreview.primaryConvergeTargetId !== null) {
        const primary = view.units.find((u) => u.id === qPreview.primaryConvergeTargetId);
        if (primary) {
          drawOverlayPillLabel(
            `核心 1.65× (~${Math.round(qPreview.primaryConvergeDamage)})·减速`,
            primary.pos.x,
            primary.pos.y - primary.radius - 28,
            '#e0f2fe',
            'rgba(56, 189, 248, 0.92)',
          );
        }
      }
      const secCount = qPreview.secondaryConvergeTargetIds.length;
      const corCount = qPreview.corridorTargetIds.length;
      if (secCount > 0 || corCount > 0) {
        const parts: string[] = [];
        if (secCount > 0) {
          parts.push(`副目标 ×${secCount} (${NIGHTSWALLOW_Q_SECONDARY_CONVERGE_MULT.toFixed(1)}×·减速)`);
        }
        if (corCount > 0) {
          parts.push(`刃路 ×${corCount} (1.0×)`);
        }
        drawOverlayPillLabel(
          parts.join(' · '),
          qPreview.aimPoint.x,
          qPreview.aimPoint.y - NIGHTSWALLOW_Q_CONVERGE_RADIUS - 14,
          '#cbd5e1',
          'rgba(148, 163, 184, 0.85)',
        );
      } else if (qPreview.primaryConvergeTargetId === null) {
        drawOverlayPillLabel(
          `双燕穿云 · 单刃约 ${Math.round(qPreview.singleBladeDamage)} · 交汇约 ${Math.round(qPreview.primaryConvergeDamage)}`,
          qPreview.aimPoint.x,
          qPreview.aimPoint.y - NIGHTSWALLOW_Q_CONVERGE_RADIUS - 14,
          '#e0f2fe',
          'rgba(56, 189, 248, 0.88)',
        );
      }
    }
  }

  // 0c) Top-layer E「暗羽幕」silence count & priority-interrupt callouts (bomber / healer / splitter)
  if (hoveredSkill === 'E') {
    const ePreview = computeNightswallowEPreview(hero, view.units);
    if (ePreview.canCast) {
      const placedPills: Array<{ x: number; y: number }> = [];
      for (const priorityId of ePreview.priorityInterruptTargetIds) {
        const enemy = view.units.find((u) => u.id === priorityId && u.alive);
        if (!enemy) continue;
        const interruptTag =
          enemy.minionArchetype === 'bomber'
            ? '打断自爆'
            : enemy.minionArchetype === 'healer'
              ? '打断治疗'
              : '禁分裂';
        let pillY = enemy.pos.y - enemy.radius - 28;
        while (
          placedPills.some((p) => Math.abs(p.x - enemy.pos.x) < 62 && Math.abs(p.y - pillY) < 20)
        ) {
          pillY -= 20;
        }
        placedPills.push({ x: enemy.pos.x, y: pillY });
        drawOverlayPillLabel(
          interruptTag,
          enemy.pos.x,
          pillY,
          COLOR_AMBER_GOLD,
          'rgba(242, 184, 75, 0.9)',
        );
      }
    }
    const eBlockedOrLocked = !ePreview.unlocked || ePreview.blockedByControl;
    const eDmgNote = ` · 约 ${Math.round(ePreview.expectedDamage)}魔伤`;
    const eSummary = !ePreview.unlocked
      ? 'E 2级解锁'
      : ePreview.blockedByControl
        ? '受控中 · 无法施放'
        : ePreview.priorityInterruptTargetIds.length > 0
          ? `暗羽幕 · 打断 ${ePreview.priorityInterruptTargetIds.length}高危 · 沉默 ${ePreview.affectedTargetIds.length}敌 (${ePreview.silenceDurationSeconds}s)${eDmgNote}`
          : ePreview.affectedTargetIds.length > 0
            ? `暗羽幕 · 沉默 ${ePreview.affectedTargetIds.length}敌 (${ePreview.silenceDurationSeconds}s)${eDmgNote} · 55%减伤`
            : `暗羽幕 · 约 ${Math.round(ePreview.expectedDamage)}魔伤 · 55%减伤 +30%移速`;
    const hasPriority = ePreview.canCast && ePreview.priorityInterruptTargetIds.length > 0;
    drawOverlayPillLabel(
      eSummary,
      hero.pos.x,
      hero.pos.y - hero.radius - 30,
      eBlockedOrLocked ? '#fca5a5' : hasPriority ? COLOR_AMBER_GOLD : '#a5f3fc',
      eBlockedOrLocked
        ? 'rgba(239, 68, 68, 0.92)'
        : hasPriority
          ? 'rgba(242, 184, 75, 0.88)'
          : 'rgba(56, 189, 248, 0.85)',
    );
  }

  if ((hero.level ?? 1) < 6) {
    if (hoveredSkill === 'R') {
      drawOverlayPillLabel(
        'R 6级解锁',
        hero.pos.x,
        hero.pos.y - hero.radius - 30,
        '#fca5a5',
        'rgba(239, 68, 68, 0.92)',
      );
    }
    return;
  }

  const nsSnap = heroSystem.getNightswallowSnapshot(hero.id, view.tick);
  const lockedTarget = findNightswallowRTarget(hero, worldTarget);
  const rReady = (hero.skillCooldownTicks?.R ?? 0) <= 0;

  for (const enemy of view.units) {
    if (!enemy.alive || enemy.team === hero.team) continue;
    const dist = Math.hypot(enemy.pos.x - hero.pos.x, enemy.pos.y - hero.pos.y);
    if (dist > NIGHTSWALLOW_R_RANGE + 200) continue;

    const preview = computeNightswallowRExecuteThreshold(
      hero,
      enemy,
      hero.armorPen ?? 0,
      hero.magicPen ?? 0,
      nsSnap.featherReady,
      playBounds,
    );
    if (preview.executeHpThreshold <= 0) continue;

    const barW =
      enemy.kind === 'boss'
        ? 76
        : enemy.kind === 'beast'
          ? 68
          : enemy.kind === 'hero'
            ? 58
            : 28;
    const barH =
      enemy.kind === 'hero' || enemy.kind === 'boss' || enemy.kind === 'beast' ? 6 : 4;
    const bx = enemy.pos.x - barW * 0.5;
    const by =
      enemy.pos.y -
      enemy.radius -
      (enemy.kind === 'hero'
        ? 22
        : enemy.kind === 'boss' || enemy.kind === 'beast'
          ? 18
          : 12);
    const threshRatio = Math.max(0, Math.min(1, preview.executeHpThreshold / Math.max(1, enemy.maxHp)));
    const notchX = bx + barW * threshRatio;

    ctx2d.save();
    // 1) Crisp vertical execute-threshold notch on every enemy HP bar (even outside 380px for planning)
    if (preview.canExecute) {
      const hpRatio = Math.max(0, Math.min(1, enemy.hp / Math.max(1, enemy.maxHp)));
      ctx2d.fillStyle = rReady ? '#38bdf8' : 'rgba(56, 189, 248, 0.55)';
      ctx2d.fillRect(bx, by, barW * hpRatio, barH);
    }
    ctx2d.strokeStyle = COLOR_WARM_IVORY;
    ctx2d.lineWidth = 2;
    ctx2d.beginPath();
    ctx2d.moveTo(notchX, by - 3);
    ctx2d.lineTo(notchX, by + barH + 3);
    ctx2d.stroke();

    // 2) Pulsing lethal lock-on reticle & 'R可斩杀' callout ONLY when truly castable + lethal (zero false positive on root!);
    //    keep the HP-bar notch always visible, but hide the text badge while hovering Q/W/E so active skill labels never collide.
    if (preview.canExecute) {
      const pulse = 1 + Math.sin(elapsedTime * 7) * 0.08;
      ctx2d.strokeStyle = '#38bdf8';
      ctx2d.lineWidth = 2.4;
      drawRegularPoly(enemy.pos.x, enemy.pos.y, (enemy.radius + 10) * pulse, 4, Math.PI / 4);
      ctx2d.stroke();

      if (hoveredSkill === null || hoveredSkill === 'R') {
        ctx2d.font = '800 11px "Segoe UI", "Microsoft YaHei", sans-serif';
        ctx2d.textAlign = 'center';
        ctx2d.lineWidth = 3;
        ctx2d.strokeStyle = 'rgba(6, 10, 22, 0.96)';
        const execBadge = `R可斩杀 (${Math.round(preview.totalExpectedDamage)})`;
        ctx2d.strokeText(execBadge, enemy.pos.x, by - 16);
        ctx2d.fillStyle = '#a5f3fc';
        ctx2d.fillText(execBadge, enemy.pos.x, by - 16);
      }
    }
    ctx2d.restore();
  }

  // 2b) Explicit 80px manual cursor aim reticle while hovering R (proves manual targeting, NOT auto-aim!);
  //     when stunned/silenced, show red control-lock pill immediately even over empty ground.
  const rBlockedByControl = hero.statuses.some(
    (s) => (s.kind === 'stun' || s.kind === 'silence') && s.remainingTicks > 0,
  );
  if (hoveredSkill === 'R') {
    if (rBlockedByControl) {
      ctx2d.save();
      ctx2d.strokeStyle = 'rgba(248, 113, 113, 0.65)';
      ctx2d.lineWidth = 1.6;
      ctx2d.setLineDash([5, 4]);
      ctx2d.beginPath();
      ctx2d.arc(worldTarget.x, worldTarget.y, NIGHTSWALLOW_R_AIM_PICK_RADIUS, 0, Math.PI * 2);
      ctx2d.stroke();
      ctx2d.setLineDash([]);
      ctx2d.restore();
      drawOverlayPillLabel(
        'R 受控 · 无法施放',
        hero.pos.x,
        hero.pos.y - hero.radius - 30,
        '#fca5a5',
        'rgba(239, 68, 68, 0.92)',
      );
      return;
    }
    ctx2d.save();
    ctx2d.strokeStyle = lockedTarget ? 'rgba(56, 189, 248, 0.9)' : 'rgba(242, 184, 75, 0.72)';
    ctx2d.lineWidth = 1.6;
    ctx2d.setLineDash([5, 4]);
    ctx2d.beginPath();
    ctx2d.arc(worldTarget.x, worldTarget.y, NIGHTSWALLOW_R_AIM_PICK_RADIUS, 0, Math.PI * 2);
    ctx2d.stroke();
    ctx2d.setLineDash([]);
    ctx2d.restore();
    if (!lockedTarget) {
      drawOverlayPillLabel(
        '将准星移至 380 码内目标',
        worldTarget.x,
        worldTarget.y - NIGHTSWALLOW_R_AIM_PICK_RADIUS - 14,
        COLOR_AMBER_GOLD,
        'rgba(242, 184, 75, 0.8)',
      );
    }
  }

  // 3) Explicit blink-behind destination marker & dash arrow for the cursor-locked R target
  const shouldShowBlink =
    lockedTarget !== null &&
    (hoveredSkill === 'R' || (hoveredSkill === null && rReady));
  if (shouldShowBlink && lockedTarget) {
    const preview = computeNightswallowRExecuteThreshold(
      hero,
      lockedTarget,
      hero.armorPen ?? 0,
      hero.magicPen ?? 0,
      nsSnap.featherReady,
      playBounds,
    );
    const { blinkDest } = preview;
    const isStrong = hoveredSkill === 'R' || preview.canExecute;
    const alpha = isStrong ? 0.95 : 0.62;

    ctx2d.save();
    if (preview.blockedByControl) {
      drawOverlayPillLabel(
        'R 受控 · 无法施放',
        hero.pos.x,
        hero.pos.y - hero.radius - 30,
        '#fca5a5',
        'rgba(239, 68, 68, 0.92)',
      );
      ctx2d.restore();
      return;
    }
    if (!preview.blockedByRoot) {
      // Dashed blink trajectory from hero -> blinkDest
      ctx2d.strokeStyle = `rgba(56, 189, 248, ${alpha.toFixed(2)})`;
      ctx2d.lineWidth = isStrong ? 2.8 : 1.8;
      ctx2d.setLineDash([8, 5]);
      ctx2d.lineDashOffset = -elapsedTime * 65;
      ctx2d.beginPath();
      ctx2d.moveTo(hero.pos.x, hero.pos.y);
      ctx2d.lineTo(blinkDest.x, blinkDest.y);
      ctx2d.stroke();
      ctx2d.setLineDash([]);

      // Explicit blink destination ring + target-facing chevron
      ctx2d.fillStyle = `rgba(56, 189, 248, ${(alpha * 0.22).toFixed(2)})`;
      ctx2d.beginPath();
      ctx2d.arc(blinkDest.x, blinkDest.y, hero.radius + 4, 0, Math.PI * 2);
      ctx2d.fill();
      ctx2d.strokeStyle = `rgba(165, 243, 252, ${alpha.toFixed(2)})`;
      ctx2d.lineWidth = 2.4;
      ctx2d.stroke();

      const toTargetAng = Math.atan2(lockedTarget.pos.y - blinkDest.y, lockedTarget.pos.x - blinkDest.x);
      ctx2d.save();
      ctx2d.translate(blinkDest.x, blinkDest.y);
      ctx2d.rotate(toTargetAng);
      ctx2d.fillStyle = COLOR_WARM_IVORY;
      ctx2d.beginPath();
      ctx2d.moveTo(hero.radius + 11, 0);
      ctx2d.lineTo(hero.radius + 2, -5);
      ctx2d.lineTo(hero.radius + 2, 5);
      ctx2d.closePath();
      ctx2d.fill();
      ctx2d.restore();
    }

    drawOverlayPillLabel(
      preview.blockedByRoot ? 'R 定身无法瞬步' : 'R 位移落点',
      blinkDest.x,
      blinkDest.y - hero.radius - 16,
      preview.blockedByRoot ? COLOR_AMBER_GOLD : '#a5f3fc',
      preview.blockedByRoot ? 'rgba(242, 184, 75, 0.85)' : 'rgba(56, 189, 248, 0.85)',
    );

    // Non-lethal execute threshold or invulnerable warning readout when hovering R
    if (hoveredSkill === 'R' && !preview.canExecute && !preview.blockedByRoot) {
      drawOverlayPillLabel(
        preview.targetInvulnerable
          ? '目标无敌 · 暂勿交R'
          : `斩杀线 ≤ ${Math.round(preview.executeHpThreshold)} HP`,
        lockedTarget.pos.x,
        lockedTarget.pos.y - lockedTarget.radius - 30,
        COLOR_AMBER_GOLD,
        'rgba(242, 184, 75, 0.82)',
      );
    }

    // Lv12 140px overkill true-damage splash radius & affected neighbor preview
    if ((hero.level ?? 1) >= 12 && hoveredSkill === 'R' && preview.canCast) {
      const hasOverkill = preview.canExecute && preview.expectedOverkillDamage > 0;
      const splashIds = hasOverkill
        ? computeNightswallowRSplashTargets(hero, lockedTarget, view.units)
        : [];
      ctx2d.strokeStyle = hasOverkill ? 'rgba(242, 184, 75, 0.82)' : 'rgba(165, 243, 252, 0.55)';
      ctx2d.lineWidth = hasOverkill ? 2.1 : 1.6;
      ctx2d.setLineDash([6, 6]);
      ctx2d.beginPath();
      ctx2d.arc(lockedTarget.pos.x, lockedTarget.pos.y, NIGHTSWALLOW_R_SPLASH_RADIUS, 0, Math.PI * 2);
      ctx2d.stroke();
      ctx2d.setLineDash([]);

      if (hasOverkill) {
        const roundedOverkill = Math.round(preview.expectedOverkillDamage);
        let lethalSplashCount = 0;
        for (const spId of splashIds) {
          const spUnit = view.units.find((u) => u.id === spId && u.alive);
          if (!spUnit) continue;
          const spLethal = preview.expectedOverkillDamage >= spUnit.hp + spUnit.shield;
          if (spLethal) lethalSplashCount += 1;
          ctx2d.strokeStyle = spLethal ? COLOR_AMBER_GOLD : '#a5f3fc';
          ctx2d.lineWidth = spLethal ? 2.4 : 1.9;
          ctx2d.beginPath();
          ctx2d.arc(spUnit.pos.x, spUnit.pos.y, spUnit.radius + 6, 0, Math.PI * 2);
          ctx2d.stroke();
        }
        const splashSummary =
          splashIds.length > 0
            ? lethalSplashCount > 0
              ? `12级溢出真伤 ~${roundedOverkill} · 溅射 ${splashIds.length}敌 (斩杀${lethalSplashCount})`
              : `12级溢出真伤 ~${roundedOverkill} · 溅射 ${splashIds.length}敌`
            : `12级溢出真伤 ~${roundedOverkill}`;
        drawOverlayPillLabel(
          splashSummary,
          blinkDest.x,
          blinkDest.y - hero.radius - 38,
          COLOR_AMBER_GOLD,
          'rgba(242, 184, 75, 0.88)',
        );
      }
    }
    ctx2d.restore();
  }
}

/**
 * 星火术士顶层星灼层数点（1/2/3 层）与 3 层 140 码殉爆圈 + Q 115/140 扩爆标注。
 */
function drawStarsparkPredictabilityOverlay(view: SimWorldView, hero: UnitState): void {
  if (!hero.alive || hero.heroId !== 'starspark') {
    return;
  }
  const ssSnap = heroSystem.getStarsparkSnapshot(hero.id, view.tick);
  const stacksMap = ssSnap.burnStacksByTarget ?? {};
  const worldTarget = screenToWorld(mouseScreen);
  const qPreview =
    hoveredSkill === 'Q'
      ? computeStarsparkQPreview(
          hero,
          view.units,
          worldTarget,
          view.mapWidth,
          view.mapHeight,
          stacksMap,
        )
      : null;
  const chainPrimedSet = new Set(
    qPreview?.canCast ? qPreview.chainPrimedTargetIds : [],
  );

  for (const enemy of view.units) {
    if (!enemy.alive || enemy.team === hero.team) continue;
    const stacks =
      stacksMap[enemy.id] ??
      (enemy.statuses.some((s) => s.kind === 'burn' && s.sourceId === hero.id && s.remainingTicks > 0)
        ? 1
        : 0);
    const willPrimeChain = chainPrimedSet.has(enemy.id);
    if (stacks <= 0 && !willPrimeChain) continue;

    // 1/2/3 glowing amber diamond pips placed cleanly above enemy status text & HP bar
    if (stacks > 0) {
      const pipY = enemy.pos.y - enemy.radius - (enemy.kind === 'hero' ? 36 : 28);
      const spacing = 9;
      const startX = enemy.pos.x - spacing;
      ctx2d.save();
      for (let i = 0; i < 3; i += 1) {
        const px = startX + i * spacing;
        const lit = i < stacks;
        ctx2d.fillStyle = lit ? (stacks >= 3 ? '#fef08a' : '#f5c443') : 'rgba(15, 23, 42, 0.78)';
        ctx2d.strokeStyle = lit ? COLOR_WARM_IVORY : 'rgba(245, 196, 67, 0.45)';
        ctx2d.lineWidth = 1.2;
        ctx2d.beginPath();
        ctx2d.moveTo(px, pipY - 3.6);
        ctx2d.lineTo(px + 3.4, pipY);
        ctx2d.lineTo(px, pipY + 3.6);
        ctx2d.lineTo(px - 3.4, pipY);
        ctx2d.closePath();
        ctx2d.fill();
        ctx2d.stroke();
      }
      ctx2d.restore();
    }

    // 140px chain-detonation ring for 3-stack enemies or Q-primed 3-stack targets
    if (stacks >= 3 || willPrimeChain) {
      ctx2d.save();
      ctx2d.strokeStyle =
        stacks >= 3 ? 'rgba(254, 240, 138, 0.72)' : 'rgba(245, 196, 67, 0.56)';
      ctx2d.lineWidth = stacks >= 3 ? 2 : 1.5;
      ctx2d.setLineDash([7, 6]);
      ctx2d.beginPath();
      ctx2d.arc(enemy.pos.x, enemy.pos.y, STARSPARK_CHAIN_DETONATE_RADIUS, 0, Math.PI * 2);
      ctx2d.stroke();
      ctx2d.setLineDash([]);
      ctx2d.restore();
    }
  }

  const clampPillY = (rawY: number): number =>
    Math.max(camY - VIEW_H * 0.5 + 94, Math.min(camY - VIEW_H * 0.5 + 192, rawY));

  if (qPreview) {
    const label = qPreview.blockedByControl
      ? '受控中 · 无法施放'
      : qPreview.willExpand
        ? qPreview.chainPrimedTargetIds.length > 0
          ? `Q 扩爆 ${STARSPARK_Q_EXPANDED_RADIUS}码 · 命中 ${qPreview.hitTargetIds.length} · 约 ${Math.round(qPreview.expectedDamage)} · 满3层殉爆`
          : `Q 扩爆 ${STARSPARK_Q_EXPANDED_RADIUS}码 · 命中 ${qPreview.hitTargetIds.length} · 约 ${Math.round(qPreview.expectedDamage)}`
        : `Q ${STARSPARK_Q_BASE_RADIUS}码 · 命中 ${qPreview.hitTargetIds.length} · 约 ${Math.round(qPreview.expectedDamage)}`;
    drawOverlayPillLabel(
      label,
      qPreview.center.x,
      clampPillY(qPreview.center.y - qPreview.effectiveRadius - 14),
      qPreview.blockedByControl
        ? '#fca5a5'
        : qPreview.willExpand
          ? '#fef08a'
          : COLOR_AMBER_GOLD,
      qPreview.blockedByControl
        ? 'rgba(239, 68, 68, 0.92)'
        : qPreview.willExpand
          ? 'rgba(254, 240, 138, 0.92)'
          : 'rgba(245, 196, 67, 0.85)',
    );
  } else if (hoveredSkill === 'W') {
    const wPrev = computeStarsparkWPreview(
      hero,
      view.units,
      worldTarget,
      view.mapWidth,
      view.mapHeight,
      stacksMap,
    );
    const burnNote =
      wPrev.willReachMaxBurnTargetIds.length > 0
        ? ` · 满3层×${wPrev.willReachMaxBurnTargetIds.length}`
        : '';
    const label = wPrev.blockedByControl
      ? '受控中 · 无法施放'
      : `焦土星轨 · 命中 ${wPrev.hitTargetIds.length}敌 · ${wPrev.slowPercent}%减速${burnNote}`;
    drawOverlayPillLabel(
      label,
      (wPrev.startPos.x + wPrev.endPos.x) * 0.5,
      clampPillY((wPrev.startPos.y + wPrev.endPos.y) * 0.5 - 24),
      wPrev.blockedByControl ? '#fca5a5' : '#fef08a',
      wPrev.blockedByControl ? 'rgba(239, 68, 68, 0.92)' : 'rgba(245, 196, 67, 0.92)',
    );
  } else if (hoveredSkill === 'E') {
    const ePrev = computeStarsparkEPreview(
      hero,
      view.units,
      worldTarget,
      view.mapWidth,
      view.mapHeight,
      getM0PlayBounds(view),
      stacksMap,
    );
    const label = !ePrev.unlocked
      ? 'E 2级解锁'
      : ePrev.blockedByControl
        ? '受控中 · 无法施放'
        : `聚星折跃 · 拉聚 ${ePrev.pullPreviews.length}敌 · 回蓝 +${ePrev.expectedManaRefund}`;
    drawOverlayPillLabel(
      label,
      ePrev.center.x,
      clampPillY(ePrev.center.y - ePrev.radius + 16),
      !ePrev.unlocked || ePrev.blockedByControl
        ? '#fca5a5'
        : ePrev.expectedManaRefund > 0
          ? '#fef08a'
          : COLOR_AMBER_GOLD,
      !ePrev.unlocked || ePrev.blockedByControl
        ? 'rgba(239, 68, 68, 0.92)'
        : ePrev.expectedManaRefund > 0
          ? 'rgba(254, 240, 138, 0.95)'
          : 'rgba(245, 196, 67, 0.88)',
    );
  } else if (hoveredSkill === 'R') {
    const rPrev = computeStarsparkRPreview(
      hero,
      view.units,
      worldTarget,
      view.mapWidth,
      view.mapHeight,
      stacksMap,
    );
    const miniNote = rPrev.spawnsMiniMeteors
      ? ` · 3小星陨各约 ${Math.round(rPrev.miniMeteorDamage)}`
      : '';
    const primedNote =
      rPrev.chainPrimedTargetIds.length > 0 ? ` · 满3层×${rPrev.chainPrimedTargetIds.length}` : '';
    const rBlockedOrLocked = !rPrev.unlocked || rPrev.blockedByControl;
    const label = !rPrev.unlocked
      ? 'R 6级解锁'
      : rPrev.blockedByControl
        ? '受控中 · 无法施放'
        : `陨星天坠 · 命中 ${rPrev.totalUniqueHitTargetIds.length}敌 · 落星约 ${Math.round(rPrev.primaryDamage)} · 陨坑总伤约 ${Math.round(rPrev.craterTotalDamage)}${miniNote}${primedNote}`;
    drawOverlayPillLabel(
      label,
      rPrev.center.x,
      clampPillY(rPrev.center.y - rPrev.primaryRadius + 24),
      rBlockedOrLocked ? '#fca5a5' : '#fff3b0',
      rBlockedOrLocked ? 'rgba(239, 68, 68, 0.92)' : 'rgba(254, 240, 138, 0.95)',
    );
  }
}

/**
 * 断潮客顶层战术预览与饮潮架势蓄伤环：
 * - 生效中 W「饮潮架势」：围绕断潮客显示脉冲蓄伤环与当前蓄伤读数；
 * - 悬停 Q / F(W) / E / R：视口安全单胶囊读数 + R 多目标衰减阶梯（100%/88%/76%/64%/55%）。
 */
function drawTidebreakerPredictabilityOverlay(view: SimWorldView, hero: UnitState): void {
  if (!hero.alive || hero.heroId !== 'tidebreaker') {
    return;
  }
  const tbSnap = heroSystem.getTidebreakerSnapshot(hero.id, hero);

  // Live W stance charging ring around Tidebreaker even when not hovering any skill
  if (tbSnap.stanceRemainingSeconds > 0) {
    const pulse = 1 + Math.sin(elapsedTime * 11) * 0.05;
    ctx2d.save();
    ctx2d.strokeStyle = 'rgba(255, 186, 122, 0.92)';
    ctx2d.lineWidth = 3.2;
    ctx2d.beginPath();
    ctx2d.arc(hero.pos.x, hero.pos.y, (hero.radius + 14) * pulse, 0, Math.PI * 2);
    ctx2d.stroke();
    ctx2d.strokeStyle = 'rgba(254, 240, 138, 0.65)';
    ctx2d.lineWidth = 1.6;
    ctx2d.setLineDash([7, 5]);
    ctx2d.beginPath();
    ctx2d.arc(hero.pos.x, hero.pos.y, hero.radius + 24, elapsedTime * 2.2, elapsedTime * 2.2 + Math.PI * 2);
    ctx2d.stroke();
    ctx2d.setLineDash([]);
    ctx2d.restore();
  }

  if (!hoveredSkill) {
    return;
  }
  const worldTarget = screenToWorld(mouseScreen);
  const clampPillY = (rawY: number): number =>
    Math.max(camY - VIEW_H * 0.5 + 94, Math.min(camY - VIEW_H * 0.5 + 192, rawY));

  if (hoveredSkill === 'Q') {
    const qPrev = computeTidebreakerQPreview(
      hero,
      view.units,
      tbSnap.q2Ready,
      worldTarget,
      view.mapWidth,
      view.mapHeight,
      getM0PlayBounds(view),
    );
    const label = qPrev.blockedByRoot
      ? '定身中 · 无法突进'
      : qPrev.blockedByControl
        ? '受控中 · 无法施放'
        : qPrev.isQ2
          ? qPrev.executeTargetIds.length > 0
            ? `回潮斩 · 命中 ${qPrev.hitTargetIds.length}敌 · 残血斩杀 ×${qPrev.executeTargetIds.length}`
            : `回潮斩 · 命中 ${qPrev.hitTargetIds.length}敌 · 145码环斩`
          : `踏浪斩 · 突进 ${Math.round(qPrev.dashDistance)}码 · 命中 ${qPrev.hitTargetIds.length}敌`;
    drawOverlayPillLabel(
      label,
      qPrev.isQ2 ? qPrev.startPos.x : (qPrev.startPos.x + qPrev.endPos.x) * 0.5,
      clampPillY(Math.min(qPrev.startPos.y, qPrev.endPos.y) - 26),
      qPrev.blockedByRoot || qPrev.blockedByControl ? '#fca5a5' : '#fef08a',
      qPrev.blockedByRoot || qPrev.blockedByControl
        ? 'rgba(239, 68, 68, 0.92)'
        : 'rgba(242, 184, 75, 0.92)',
    );
    return;
  }

  if (hoveredSkill === 'W') {
    const wPrev = computeTidebreakerWPreview(hero, view.units, tbSnap.stanceStoredDamage);
    const healNote =
      wPrev.expectedHeal > 0 ? ` · 回血约 +${Math.round(wPrev.expectedHeal)}` : '';
    const label = wPrev.blockedByControl
      ? '受控中 · 无法施放'
      : `饮潮架势 · 190码命中 ${wPrev.hitTargetIds.length}敌 · 反震约 ${Math.round(wPrev.expectedBurstDamage)}${healNote}`;
    drawOverlayPillLabel(
      label,
      hero.pos.x,
      clampPillY(hero.pos.y - wPrev.radius + 20),
      wPrev.blockedByControl ? '#fca5a5' : '#ffba7a',
      wPrev.blockedByControl ? 'rgba(239, 68, 68, 0.92)' : 'rgba(230, 126, 34, 0.92)',
    );
    return;
  }

  if (hoveredSkill === 'E') {
    const ePrev = computeTidebreakerEPreview(
      hero,
      view.units,
      worldTarget,
      view.mapWidth,
      view.mapHeight,
      getM0PlayBounds(view),
    );
    const pullNote =
      ePrev.pullAndMarkTargetIds.length > 0
        ? ` · 拉近印记 ${ePrev.pullAndMarkTargetIds.length}目标(+${Math.round(ePrev.markHealPerAttack)}血/击)`
        : '';
    const label = !ePrev.unlocked
      ? 'E 2级解锁'
      : ePrev.blockedByControl
        ? '受控中 · 无法施放'
        : `断流锁刃 · 命中 ${ePrev.hitTargetIds.length}敌 · ${ePrev.slowPercent}%减速${pullNote}`;
    const eAlert = !ePrev.unlocked || ePrev.blockedByControl;
    drawOverlayPillLabel(
      label,
      (ePrev.startPos.x + ePrev.endPos.x) * 0.5,
      clampPillY((ePrev.startPos.y + ePrev.endPos.y) * 0.5 - 24),
      eAlert
        ? '#fca5a5'
        : ePrev.pullAndMarkTargetIds.length > 0
          ? '#fef08a'
          : '#ffba7a',
      eAlert
        ? 'rgba(239, 68, 68, 0.92)'
        : ePrev.pullAndMarkTargetIds.length > 0
          ? 'rgba(254, 240, 138, 0.92)'
          : 'rgba(230, 126, 34, 0.9)',
    );
    return;
  }

  if (hoveredSkill !== 'R') {
    return;
  }
  const preview = computeTidebreakerRPreview(hero, view.units, worldTarget);
  if (!preview.canCast) {
    const blockedLabel = (hero.level ?? 1) < 6 ? 'R 6级解锁' : '受控中 · 无法施放';
    drawOverlayPillLabel(
      blockedLabel,
      hero.pos.x,
      clampPillY(hero.pos.y - hero.radius - 34),
      '#fca5a5',
      'rgba(239, 68, 68, 0.92)',
    );
    return;
  }

  const placedPills: Array<{ x: number; y: number }> = [];
  for (const t of preview.targets) {
    const enemy = view.units.find((u) => u.id === t.unitId && u.alive);
    if (!enemy) continue;
    const pct = Math.round(t.falloffMultiplier * 100);
    const suffix = `${t.shattersShieldOrDr ? '·破盾' : ''}${t.willKill ? '·斩' : ''}`;
    let pillY = enemy.pos.y - enemy.radius - 26;
    while (placedPills.some((p) => Math.abs(p.x - enemy.pos.x) < 62 && Math.abs(p.y - pillY) < 20)) {
      pillY -= 20;
    }
    placedPills.push({ x: enemy.pos.x, y: pillY });
    drawOverlayPillLabel(
      `#${t.hitOrder + 1} ${pct}%${suffix}`,
      enemy.pos.x,
      pillY,
      t.willKill ? '#fff3d1' : '#ffba7a',
      t.willKill ? 'rgba(242, 184, 75, 0.92)' : 'rgba(230, 126, 34, 0.85)',
    );
  }

  const multStr = preview.totalDamageMultiplier.toFixed(2);
  const refundStr =
    preview.estimatedCdRefundPercent > 0 ? ` · 返CD ${preview.estimatedCdRefundPercent}%` : '';
  drawOverlayPillLabel(
    `沧海一断 ×${multStr} · 命中 ${preview.targets.length}敌 · 预计斩杀 ${preview.estimatedKills}${refundStr}`,
    hero.pos.x,
    clampPillY(hero.pos.y - hero.radius - 34),
    COLOR_WARM_IVORY,
    'rgba(230, 126, 34, 0.92)',
  );
}

/**
 * 灯语者顶层战术预览与「不灭长明」救场反馈层（绘制在单位之上避免文字遮挡）：
 * - 生效中 R：每个无敌友军上方展示实时「长明无敌 X.Xs」与「绝境救下 / 已挡 XXX」金标；
 * - 悬停 Q / F(W) / E / R：精确显示低血急救(+30%)、护塔/友盾、加速打断与全图庇护/濒危急救汇总。
 */
function drawLanternkeeperPredictabilityOverlay(view: SimWorldView, hero: UnitState): void {
  if (!hero.alive || hero.heroId !== 'lanternkeeper') {
    return;
  }
  const worldTarget = screenToWorld(mouseScreen);
  const lkSnap = heroSystem.getLanternkeeperSnapshot(hero.id, view.tick);

  // 1) Live R「不灭长明」active sanctuary countdown & clutch-save callouts above every invulnerable ally hero
  if (lkSnap.eternalInvulnActiveCount > 0) {
    const remSec = Math.max(0.1, lkSnap.eternalRemainingSeconds ?? 0);
    const totalSec = Math.max(0.1, lkSnap.eternalTotalDurationSeconds ?? 2.0);
    const ratio = Math.max(0, Math.min(1, remSec / totalSec));
    const blocked = lkSnap.eternalBlockedDamage ?? 0;
    const saves = lkSnap.eternalLethalSaveCount ?? 0;

    for (const ally of view.units) {
      if (
        !ally.alive ||
        ally.team !== hero.team ||
        ally.kind !== 'hero' ||
        !ally.statuses.some((s) => s.kind === 'invulnerable' && s.remainingTicks > 0)
      ) {
        continue;
      }
      // Crisp radial invulnerability countdown arc around protected hero
      ctx2d.save();
      ctx2d.strokeStyle = '#fff3b0';
      ctx2d.lineWidth = 3.4;
      ctx2d.beginPath();
      ctx2d.arc(
        ally.pos.x,
        ally.pos.y,
        ally.radius + 20,
        -Math.PI / 2,
        -Math.PI / 2 + Math.PI * 2 * ratio,
      );
      ctx2d.stroke();
      ctx2d.restore();

      const isSavedHero = saves > 0 && ally.id !== hero.id;
      const pillText = isSavedHero
        ? `★ 救下 · ${remSec.toFixed(1)}s`
        : ally.id === hero.id && blocked > 0
          ? `长明 ${remSec.toFixed(1)}s · 挡${blocked}`
          : `无敌 ${remSec.toFixed(1)}s`;
      drawOverlayPillLabel(
        pillText,
        ally.pos.x,
        ally.pos.y - ally.radius - 36,
        '#fff3b0',
        isSavedHero ? 'rgba(255, 243, 176, 0.96)' : 'rgba(253, 186, 116, 0.92)',
      );
    }
  }

  // 2) Hover previews for Q / W(F) / E / R
  const clampLkPillY = (rawY: number) =>
    Math.max(camY - VIEW_H * 0.5 + 80, Math.min(camY + VIEW_H * 0.5 - 32, rawY));
  if (hoveredSkill === 'W') {
    const preview = computeLanternkeeperWPreview(hero, view.units, worldTarget);
    if (preview.blockedByControl) {
      drawOverlayPillLabel(
        '受控中 · 无法施放',
        hero.pos.x,
        clampLkPillY(hero.pos.y - hero.radius - 30),
        '#fca5a5',
        'rgba(239, 68, 68, 0.92)',
      );
      return;
    }
    const target = view.units.find((u) => u.id === preview.targetId && u.alive);
    if (!target) return;
    const shieldVal = Math.round(preview.shieldAmount);
    const text =
      preview.targetKind === 'tower'
        ? `F 塔盾 +${shieldVal} · 塔攻速+20%`
        : `F 友盾 +${shieldVal} · 移速+25%`;
    drawOverlayPillLabel(
      text,
      target.pos.x,
      clampLkPillY(target.pos.y - target.radius - 30),
      preview.targetKind === 'tower' ? '#fff3b0' : COLOR_SHIELD_CYAN,
      preview.targetKind === 'tower' ? 'rgba(253, 186, 116, 0.92)' : 'rgba(142, 242, 255, 0.88)',
    );
    return;
  }

  if (hoveredSkill === 'Q') {
    const qPrev = computeLanternkeeperQPreview(
      hero,
      view.units,
      worldTarget,
      view.mapWidth,
      view.mapHeight,
    );
    if (qPrev.blockedByControl) {
      drawOverlayPillLabel(
        '受控中 · 无法施放',
        hero.pos.x,
        clampLkPillY(hero.pos.y - hero.radius - 30),
        '#fca5a5',
        'rgba(239, 68, 68, 0.92)',
      );
      return;
    }
    for (const critId of qPrev.criticalAllyTargetIds) {
      const ally = view.units.find((u) => u.id === critId && u.alive);
      if (!ally) continue;
      drawOverlayPillLabel(
        `低血急救 +${Math.round(qPrev.lowHpHealAmount)} (+30%)`,
        ally.pos.x,
        clampLkPillY(ally.pos.y - ally.radius - 30),
        '#86efac',
        'rgba(74, 222, 128, 0.92)',
      );
    }
    const qSummaryParts: string[] = [];
    if (qPrev.allyTargetIds.length > 0) {
      qSummaryParts.push(`治疗 ${qPrev.allyTargetIds.length}友 (+${Math.round(qPrev.normalHealAmount)})`);
    }
    if (qPrev.enemyTargetIds.length > 0) {
      qSummaryParts.push(`伤敌 ${qPrev.enemyTargetIds.length}敌 (~${Math.round(qPrev.enemyMagicDamage)}魔伤)`);
    }
    const qLabel =
      qSummaryParts.length > 0
        ? qSummaryParts.join(' · ')
        : `明灯甘露 ${LANTERNKEEPER_Q_RADIUS}码 · 治疗+${Math.round(qPrev.normalHealAmount)} / 魔伤${Math.round(qPrev.enemyMagicDamage)}`;
    drawOverlayPillLabel(
      qLabel,
      qPrev.aimPoint.x,
      clampLkPillY(qPrev.aimPoint.y - LANTERNKEEPER_Q_RADIUS - 14),
      '#fff3b0',
      'rgba(253, 186, 116, 0.88)',
    );
    return;
  }

  if (hoveredSkill === 'E') {
    const ePrev = computeLanternkeeperEPreview(
      hero,
      view.units,
      worldTarget,
      view.mapWidth,
      view.mapHeight,
    );
    if (!ePrev.unlocked || ePrev.blockedByControl) {
      drawOverlayPillLabel(
        !ePrev.unlocked ? 'E 2级解锁' : '受控中 · 无法施放',
        hero.pos.x,
        clampLkPillY(hero.pos.y - hero.radius - 30),
        '#fca5a5',
        'rgba(239, 68, 68, 0.92)',
      );
      return;
    }
    const eParts: string[] = [`5跳总伤约 ${Math.round(ePrev.expectedTotalDamage)}`];
    if (ePrev.allyTargetIds.length > 0) eParts.push(`加速 ${ePrev.allyTargetIds.length}友`);
    if (ePrev.enemyTargetIds.length > 0) eParts.push(`减速 ${ePrev.enemyTargetIds.length}敌`);
    if (ePrev.interruptibleEnemyIds.length > 0) {
      eParts.push(`打断冲锋 ${ePrev.interruptibleEnemyIds.length}敌`);
    }
    drawOverlayPillLabel(
      `引路风灯 · ${eParts.join(' · ')}`,
      (ePrev.start.x + ePrev.end.x) * 0.5,
      clampLkPillY(Math.min(ePrev.start.y, ePrev.end.y) - 18),
      '#fff3b0',
      'rgba(253, 186, 116, 0.88)',
    );
    return;
  }

  if (hoveredSkill === 'R') {
    const rPrev = computeLanternkeeperRPreview(hero, view.units);
    if (!rPrev.unlocked || rPrev.blockedByControl) {
      drawOverlayPillLabel(
        !rPrev.unlocked ? 'R 6级解锁' : '受控中 · 无法施放',
        hero.pos.x,
        clampLkPillY(hero.pos.y - hero.radius - 34),
        '#fca5a5',
        'rgba(239, 68, 68, 0.92)',
      );
      return;
    }
    for (const critId of rPrev.criticalAllyHeroIds) {
      const ally = view.units.find((u) => u.id === critId && u.alive);
      if (!ally) continue;
      drawOverlayPillLabel(
        '濒危待救 · 立即无敌!',
        ally.pos.x,
        clampLkPillY(ally.pos.y - ally.radius - 32),
        '#fff3b0',
        'rgba(242, 184, 75, 0.95)',
      );
    }
    for (const towerId of rPrev.fortifiedTowerIds) {
      const tower = view.units.find((u) => u.id === towerId && u.alive);
      if (!tower) continue;
      drawOverlayPillLabel(
        `12级护塔盾 +${Math.round(rPrev.lv12TowerShieldAmount)} · 25%减伤`,
        tower.pos.x,
        clampLkPillY(tower.pos.y - tower.radius - 30),
        '#fff3b0',
        'rgba(253, 186, 116, 0.92)',
      );
    }
    const rParts: string[] = [
      `全图庇护 ${rPrev.allyHeroIds.length}友 (${rPrev.invulnDurationSeconds.toFixed(1).replace(/\.0$/, '')}s无敌)`,
      `结束回血+${Math.round(rPrev.baseEndHeal)}`,
    ];
    if (rPrev.criticalAllyHeroIds.length > 0) {
      rParts.push(`急救 ${rPrev.criticalAllyHeroIds.length}残血`);
    }
    if (rPrev.totalCleansableStatuses > 0) {
      rParts.push(`驱散 ${rPrev.totalCleansableStatuses}控`);
    }
    if (rPrev.fortifiedTowerIds.length > 0) {
      rParts.push(`护塔 ${rPrev.fortifiedTowerIds.length}座(+${Math.round(rPrev.lv12TowerShieldAmount)})`);
    }
    drawOverlayPillLabel(
      rParts.join(' · '),
      hero.pos.x,
      clampLkPillY(hero.pos.y - hero.radius - 34),
      '#fff3b0',
      'rgba(253, 186, 116, 0.94)',
    );
  }
}

/**
 * 铁壁顶层战术预览与三拍重盾反馈层（绘制在单位之上避免遮挡）：
 * - E「战吼聚潮」嘲讽倒计时（暖琥珀金，紧贴铁壁上方）与 R「千钧封岳」定身倒计时（青铜/熔金，环壁北缘）严格分层高亮，
 *   让玩家一眼看清 E/R 连控衔接窗口与 12 级蓄力二爆倒计时；
 * - 悬停 Q / F(W) / E / R：展示单枚清爽汇总胶囊，零密集波次文字堆叠。
 */
function drawIronwallPredictabilityOverlay(view: SimWorldView, hero: UnitState): void {
  if (hero.heroId !== 'ironwall') {
    return;
  }
  const worldTarget = screenToWorld(mouseScreen);
  const iwSnap = heroSystem.getIronwallSnapshot(hero.id);

  // 1) Active R「千钧封岳」bastion radial countdown arc + north-rim badge (persists even if Ironwall dies!)
  if (iwSnap.activeSealRings > 0) {
    const sealZone = view.zones.find(
      (z) => z.label === '千钧封岳' && z.sourceId === hero.id,
    );
    const remSec = Math.max(0.1, iwSnap.sealRingRemainingSeconds ?? 0);
    const totalSec = Math.max(0.1, iwSnap.sealRingTotalDurationSeconds ?? 3.0);
    const ratio = Math.max(0, Math.min(1, remSec / totalSec));
    const detonates = Boolean(iwSnap.sealRingDetonatesOnExpire);
    const chargeUrgent = detonates && remSec <= 0.85;
    if (sealZone) {
      ctx2d.save();
      ctx2d.strokeStyle = chargeUrgent ? '#fff3b0' : '#f3d08a';
      ctx2d.lineWidth = chargeUrgent ? 5.2 : 3.8;
      ctx2d.beginPath();
      ctx2d.arc(
        sealZone.pos.x,
        sealZone.pos.y,
        sealZone.radius + 8,
        -Math.PI / 2,
        -Math.PI / 2 + Math.PI * 2 * ratio,
      );
      ctx2d.stroke();
      ctx2d.restore();

      const rooted = iwSnap.sealRingRootedCount ?? 0;
      const rimText = `封岳定身 ${rooted}敌 · ${remSec.toFixed(1)}s${detonates ? (chargeUrgent ? ' · 即将引爆!' : '（蓄二爆）') : ''}`;
      // Place badge along the north rim of the seal ring so it never collides with hero overhead E taunt badge
      const rimY = Math.max(camY - VIEW_H * 0.5 + 72, sealZone.pos.y - sealZone.radius + 26);
      drawOverlayPillLabel(
        rimText,
        sealZone.pos.x,
        rimY,
        chargeUrgent ? '#fff3b0' : '#f5e6c8',
        chargeUrgent ? 'rgba(255, 200, 87, 0.96)' : 'rgba(200, 155, 84, 0.94)',
      );
    }
  }

  if (!hero.alive) {
    return;
  }

  // 2) Active E「战吼聚潮」amber-gold taunt arc + distinct overhead badge above Ironwall
  const tauntSec = iwSnap.tauntRemainingSeconds ?? 0;
  if (iwSnap.lastTauntCount > 0 && tauntSec > 0) {
    const defE = getHeroDefinition('ironwall').skills.E;
    const rankIdx = (hero.level ?? 1) >= 9 ? 1 : 0;
    const totalTaunt = defE.duration?.[rankIdx] ?? 2.0;
    const ratio = Math.max(0, Math.min(1, tauntSec / totalTaunt));
    ctx2d.save();
    ctx2d.strokeStyle = '#fbbf24';
    ctx2d.lineWidth = 3.2;
    ctx2d.beginPath();
    ctx2d.arc(
      hero.pos.x,
      hero.pos.y,
      hero.radius + 17,
      -Math.PI / 2,
      -Math.PI / 2 + Math.PI * 2 * ratio,
    );
    ctx2d.stroke();
    ctx2d.restore();

    if (!hoveredSkill) {
      drawOverlayPillLabel(
        `嘲讽 ${iwSnap.lastTauntCount}敌 · ${Math.max(0.1, tauntSec).toFixed(1)}s`,
        hero.pos.x,
        hero.pos.y - hero.radius - 36,
        '#fef3c7',
        'rgba(245, 158, 11, 0.95)',
      );
    }
  }

  // 3) Hover tactical single-pill summaries (1:1 with computeIronwallQ/W/E/RPreview)
  if (hoveredSkill === 'Q') {
    const qPrev = computeIronwallQPreview(
      hero,
      view.units,
      worldTarget,
      view.mapWidth,
      view.mapHeight,
      getM0PlayBounds(view),
    );
    const label = qPrev.blockedByRoot
      ? '定身中 · 无法冲锋'
      : qPrev.blockedByControl
        ? '受控中 · 无法施放'
        : qPrev.willRefundCd
          ? `聚拢 ${qPrev.hitTargetIds.length}敌 · 返35%冷却!`
          : `聚拢 ${qPrev.hitTargetIds.length}敌（差${qPrev.hitsNeededForRefund}敌返CD）`;
    const qPillY = Math.max(
      camY - VIEW_H * 0.5 + 94,
      Math.min(camY - VIEW_H * 0.5 + 192, qPrev.gatherPoint.y - 24),
    );
    drawOverlayPillLabel(
      label,
      qPrev.gatherPoint.x,
      qPillY,
      qPrev.blockedByRoot || qPrev.blockedByControl
        ? '#fca5a5'
        : qPrev.willRefundCd
          ? '#fff3b0'
          : '#f3d08a',
      qPrev.blockedByRoot || qPrev.blockedByControl
        ? 'rgba(239, 68, 68, 0.92)'
        : qPrev.willRefundCd
          ? 'rgba(242, 184, 75, 0.96)'
          : 'rgba(200, 155, 84, 0.9)',
    );
  } else if (hoveredSkill === 'W') {
    const wPrev = computeIronwallWPreview(hero, view.units);
    const label = wPrev.blockedByControl
      ? '受控中 · 无法施放'
      : wPrev.sharedTowerPos
        ? `自盾 +${Math.round(wPrev.selfShield)} · 护塔分盾 +${Math.round(wPrev.sharedTowerShield)}`
        : `自盾 +${Math.round(wPrev.selfShield)} · ${wPrev.damageReductionPercent}%减伤（260码内无友塔）`;
    const wPillY = Math.max(camY - VIEW_H * 0.5 + 94, hero.pos.y - wPrev.shareRadius + 24);
    drawOverlayPillLabel(
      label,
      hero.pos.x,
      wPillY,
      wPrev.blockedByControl ? '#fca5a5' : wPrev.sharedTowerPos ? '#c8f8ff' : '#f3d08a',
      wPrev.blockedByControl
        ? 'rgba(239, 68, 68, 0.92)'
        : wPrev.sharedTowerPos
          ? 'rgba(142, 242, 255, 0.94)'
          : 'rgba(200, 155, 84, 0.9)',
    );
  } else if (hoveredSkill === 'E') {
    const ePrev = computeIronwallEPreview(hero, view.units);
    const eBlocked = !ePrev.unlocked || ePrev.blockedByControl;
    const prioNote =
      ePrev.priorityTargetIds.length > 0 ? ` · 高危${ePrev.priorityTargetIds.length}` : '';
    const label = !ePrev.unlocked
      ? 'E 2级解锁'
      : ePrev.blockedByControl
        ? '受控中 · 无法施放'
        : `嘲讽 ${ePrev.tauntTargetIds.length}敌 · ${ePrev.tauntDurationSeconds.toFixed(1)}s · 破甲${ePrev.armorShredPercent}%${prioNote}`;
    const ePillY = Math.max(camY - VIEW_H * 0.5 + 94, hero.pos.y - ePrev.radius + 24);
    drawOverlayPillLabel(
      label,
      hero.pos.x,
      ePillY,
      eBlocked ? '#fca5a5' : '#fef3c7',
      eBlocked ? 'rgba(239, 68, 68, 0.92)' : 'rgba(245, 158, 11, 0.94)',
    );
  } else if (hoveredSkill === 'R') {
    const rPrev = computeIronwallRPreview(hero, view.units);
    const rBlocked = !rPrev.unlocked || rPrev.blockedByControl;
    const detNote = rPrev.detonatesOnExpire
      ? ` · 12级二爆 ~${Math.round(rPrev.detonateDamage)}`
      : '';
    const label = !rPrev.unlocked
      ? 'R 6级解锁'
      : rPrev.blockedByControl
        ? '受控中 · 无法施放'
        : `封岳定身 ${rPrev.rootTargetIds.length}敌 · ${rPrev.durationSeconds.toFixed(1)}s${detNote}`;
    const rPillY = Math.max(camY - VIEW_H * 0.5 + 94, hero.pos.y - rPrev.radius + 26);
    drawOverlayPillLabel(
      label,
      hero.pos.x,
      rPillY,
      rBlocked ? '#fca5a5' : rPrev.detonatesOnExpire ? '#fff3b0' : '#f3d08a',
      rBlocked
        ? 'rgba(239, 68, 68, 0.92)'
        : rPrev.detonatesOnExpire
          ? 'rgba(255, 200, 87, 0.95)'
          : 'rgba(200, 155, 84, 0.92)',
    );
  }
}

/**
 * 风翎克制型战斗可读性顶层叠加层：
 * 1) 血条上方 32×3px 微型 4 格节拍条 + 第 4 箭「贯风箭」就绪时仅在弓尖点亮极简翠白箭镞（零光环/零泛光/零刷屏文字，团战绝不与铁壁/灯语者特效打架）；
 * 2) 悬停 Q/F/E/R 时输出 1:1 战术单胶囊摘要，并严格钳制在画布视口安全带 [94, 192] 内防裁切防浮卡遮挡。
 */
function drawWindplumePredictabilityOverlay(view: SimWorldView, hero: UnitState): void {
  if (!hero.alive || hero.heroId !== 'windplume') {
    return;
  }
  const wpSnap = heroSystem.getWindplumeSnapshot(hero.id);

  // 1) Micro 4-pip cadence strip tucked tightly above Windplume's own HP bar (32×3px total, zero ring overlap)
  const totalPips = WINDPLUME_PIERCING_SHOT_INTERVAL;
  const filledPips = Math.max(0, Math.min(totalPips, totalPips - wpSnap.shotsUntilPiercing));
  const ready = wpSnap.nextShotIsPiercing;
  const pipW = 6;
  const pipGap = 2.5;
  const stripW = totalPips * pipW + (totalPips - 1) * pipGap;
  const stripX = hero.pos.x - stripW * 0.5;
  const stripY = hero.pos.y - hero.radius - 28;

  ctx2d.save();
  ctx2d.fillStyle = 'rgba(6, 10, 22, 0.9)';
  ctx2d.fillRect(stripX - 1.5, stripY - 1, stripW + 3, 5);
  for (let i = 0; i < totalPips; i += 1) {
    const px = stripX + i * (pipW + pipGap);
    if (i < filledPips) {
      ctx2d.fillStyle = ready ? '#86efac' : '#4ade80';
    } else if (i === totalPips - 1 && ready) {
      // Ready 4th pip: crisp warm-ivory highlight without bloom
      ctx2d.fillStyle = '#fff3d1';
    } else {
      ctx2d.fillStyle = 'rgba(148, 163, 184, 0.3)';
    }
    ctx2d.fillRect(px, stripY, pipW, 3);
  }
  ctx2d.restore();

  // 2) Restrained bow-tip emerald broadhead ONLY when next basic attack is piercing (4th shot ready)
  //    Replaces/sharpens her existing bow-tip facing chevron with a crisp dark-outlined emerald-ivory point — zero halo/bloom!
  if (ready) {
    ctx2d.save();
    ctx2d.translate(hero.pos.x, hero.pos.y);
    ctx2d.rotate(hero.facing);
    ctx2d.beginPath();
    ctx2d.moveTo(hero.radius + 25, 0);
    ctx2d.lineTo(hero.radius + 13, -5.8);
    ctx2d.lineTo(hero.radius + 16.5, 0);
    ctx2d.lineTo(hero.radius + 13, 5.8);
    ctx2d.closePath();
    ctx2d.lineWidth = 2.2;
    ctx2d.strokeStyle = 'rgba(6, 13, 24, 0.96)';
    ctx2d.stroke();
    ctx2d.fillStyle = '#6ee7b7';
    ctx2d.fill();

    // Subtle ivory arrowhead spine + nocked dot on bow tip
    ctx2d.strokeStyle = '#ecfdf5';
    ctx2d.lineWidth = 1.4;
    ctx2d.beginPath();
    ctx2d.moveTo(hero.radius + 16, 0);
    ctx2d.lineTo(hero.radius + 23.5, 0);
    ctx2d.stroke();

    ctx2d.fillStyle = '#ecfdf5';
    ctx2d.beginPath();
    ctx2d.arc(hero.radius * 1.28, 0, 2.2, 0, Math.PI * 2);
    ctx2d.fill();
    ctx2d.restore();
  }

  // 3) Hover tactical single-pill summaries clamped in viewport-safe band [94, 192]
  if (!hoveredSkill) return;
  const worldTarget = screenToWorld(mouseScreen);
  const clampPillY = (rawY: number): number =>
    Math.max(camY - VIEW_H * 0.5 + 94, Math.min(camY - VIEW_H * 0.5 + 192, rawY));

  if (hoveredSkill === 'Q') {
    const qPrev = computeWindplumeQPreview(hero, view.units, worldTarget);
    const label = qPrev.blockedByControl
      ? '受控中 · 无法施放'
      : qPrev.maxArrowsOnSingleTarget >= 2
        ? `齐射 ${qPrev.totalTargetIds.length}敌 · 单体最高${qPrev.maxArrowsOnSingleTarget}箭`
        : `齐射命中 ${qPrev.totalTargetIds.length}敌 · 减速20%`;
    const qAnchorX = hero.pos.x + qPrev.aimDir.x * 135;
    const qAnchorY = clampPillY(hero.pos.y + qPrev.aimDir.y * 135 - 24);
    drawOverlayPillLabel(
      label,
      qAnchorX,
      qAnchorY,
      qPrev.blockedByControl
        ? '#fca5a5'
        : qPrev.maxArrowsOnSingleTarget >= 2
          ? '#fff3b0'
          : '#bbf7d0',
      qPrev.blockedByControl
        ? 'rgba(239, 68, 68, 0.92)'
        : qPrev.maxArrowsOnSingleTarget >= 2
          ? 'rgba(242, 184, 75, 0.94)'
          : 'rgba(74, 222, 128, 0.92)',
    );
  } else if (hoveredSkill === 'W') {
    const wPrev = computeWindplumeWPreview(
      hero,
      view.units,
      worldTarget,
      view.mapWidth,
      view.mapHeight,
      getM0PlayBounds(view),
    );
    const label = wPrev.blockedByRoot
      ? '定身中 · 无法滑步'
      : wPrev.blockedByControl
        ? '受控中 · 无法施放'
        : `滑步 ${Math.round(wPrev.actualDashDist)}码 · 击退${wPrev.knockbackPreviews.length}敌 · 射程+${WINDPLUME_W_RANGE_BONUS}${wPrev.willRefreshWindStacks ? ' · 续风' : ''}`;
    const isBlocked = wPrev.blockedByRoot || wPrev.blockedByControl;
    drawOverlayPillLabel(
      label,
      wPrev.endPos.x,
      clampPillY(wPrev.endPos.y - hero.radius - 24),
      isBlocked ? '#fca5a5' : '#bbf7d0',
      isBlocked ? 'rgba(239, 68, 68, 0.92)' : 'rgba(74, 222, 128, 0.92)',
    );
  } else if (hoveredSkill === 'E') {
    const ePrev = computeWindplumeEPreview(hero, view.units);
    const eBlocked = !ePrev.unlocked || ePrev.blockedByControl;
    const specialNote =
      ePrev.specialPenTargetIds.length > 0
        ? ` · 破甲特攻${ePrev.specialPenTargetIds.length}`
        : '';
    const label = !ePrev.unlocked
      ? 'E 2级解锁'
      : ePrev.blockedByControl
        ? '受控中 · 无法施放'
        : `射程内 ${ePrev.inRangeTargetIds.length}敌${specialNote} · 单次上限${ePrev.perHitCap}`;
    drawOverlayPillLabel(
      label,
      hero.pos.x,
      clampPillY(hero.pos.y - ePrev.attackRange * 0.45),
      eBlocked ? '#fca5a5' : ePrev.specialPenTargetIds.length > 0 ? '#fef08a' : '#bbf7d0',
      eBlocked
        ? 'rgba(239, 68, 68, 0.92)'
        : ePrev.specialPenTargetIds.length > 0
          ? 'rgba(242, 184, 75, 0.94)'
          : 'rgba(74, 222, 128, 0.9)',
    );
  } else if (hoveredSkill === 'R') {
    const rPrev = computeWindplumeRPreview(hero, view.units, worldTarget);
    const rBlocked = !rPrev.unlocked || rPrev.blockedByControl;
    const bonusNote =
      rPrev.bonusTargetIds.length > 0 ? ` · 远狙+20% ×${rPrev.bonusTargetIds.length}` : '';
    const twNote =
      rPrev.createsTailwind ? ` · 顺风加速${rPrev.tailwindAllyIds.length}友` : '';
    const label = !rPrev.unlocked
      ? 'R 6级解锁'
      : rPrev.blockedByControl
        ? '受控中 · 无法施放'
        : `贯岳命中 ${rPrev.hitTargetIds.length}敌${bonusNote}${twNote}`;
    drawOverlayPillLabel(
      label,
      hero.pos.x + rPrev.aimDir.x * 160,
      clampPillY(hero.pos.y + rPrev.aimDir.y * 160 - 24),
      rBlocked ? '#fca5a5' : rPrev.bonusTargetIds.length > 0 ? '#fff3b0' : '#bbf7d0',
      rBlocked
        ? 'rgba(239, 68, 68, 0.92)'
        : rPrev.bonusTargetIds.length > 0
          ? 'rgba(242, 184, 75, 0.95)'
          : 'rgba(74, 222, 128, 0.92)',
    );
  }
}

function drawDuskbellShapePreview(
  hero: UnitState,
  slot: SkillSlot,
  _aimDir: Vec2,
  alphaScale: number,
  targetPosOverride?: Vec2,
): void {
  const worldTarget = targetPosOverride ?? screenToWorld(mouseScreen);
  const unitMap = new Map<EntityId, UnitState>();
  for (const u of latestView.units) {
    if (u.alive) unitMap.set(u.id, u);
  }
  ctx2d.save();

  switch (slot) {
    case 'Q': {
      // 1:1 鸣铎震波梯形扇（近半宽 50 -> 远半宽 95，射程 300）
      const qPrev = computeDuskbellQPreview(hero, worldTarget, latestView.units);
      const qDisabled = qPrev.blockedByControl || !hero.alive || hero.hp <= 0;
      const d = qPrev.direction;
      const px = -d.y;
      const py = d.x;
      const p0x = qPrev.origin.x + px * qPrev.nearHalfWidth;
      const p0y = qPrev.origin.y + py * qPrev.nearHalfWidth;
      const p1x = qPrev.origin.x - px * qPrev.nearHalfWidth;
      const p1y = qPrev.origin.y - py * qPrev.nearHalfWidth;
      const farX = qPrev.origin.x + d.x * qPrev.range;
      const farY = qPrev.origin.y + d.y * qPrev.range;
      const p2x = farX - px * qPrev.farHalfWidth;
      const p2y = farY - py * qPrev.farHalfWidth;
      const p3x = farX + px * qPrev.farHalfWidth;
      const p3y = farY + py * qPrev.farHalfWidth;

      ctx2d.fillStyle = qDisabled
        ? `rgba(239, 68, 68, ${(0.07 * alphaScale).toFixed(3)})`
        : `rgba(45, 212, 191, ${(0.14 * alphaScale).toFixed(3)})`;
      ctx2d.beginPath();
      ctx2d.moveTo(p0x, p0y);
      ctx2d.lineTo(p3x, p3y);
      ctx2d.lineTo(p2x, p2y);
      ctx2d.lineTo(p1x, p1y);
      ctx2d.closePath();
      ctx2d.fill();

      ctx2d.strokeStyle = qDisabled
        ? `rgba(248, 113, 113, ${(0.72 * alphaScale).toFixed(3)})`
        : `rgba(153, 246, 228, ${(0.85 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = qDisabled ? 2 : 2.2;
      ctx2d.setLineDash([8, 5]);
      ctx2d.stroke();
      ctx2d.setLineDash([]);

      if (!qDisabled) {
        // 3 道青铜音波弧线
        const ang = Math.atan2(d.y, d.x);
        for (const frac of [0.35, 0.65, 0.92]) {
          ctx2d.strokeStyle = `rgba(45, 212, 191, ${(0.52 * alphaScale).toFixed(3)})`;
          ctx2d.lineWidth = 1.6;
          ctx2d.beginPath();
          ctx2d.arc(qPrev.origin.x, qPrev.origin.y, qPrev.range * frac, ang - 0.34, ang + 0.34);
          ctx2d.stroke();
        }

        const shredSet = new Set(qPrev.shredEnemyIds);
        for (const id of qPrev.hitEnemyIds) {
          const enemy = unitMap.get(id);
          if (!enemy) continue;
          const isShred = shredSet.has(id);
          ctx2d.strokeStyle = isShred
            ? `rgba(242, 184, 75, ${(0.95 * alphaScale).toFixed(3)})`
            : `rgba(153, 246, 228, ${(0.9 * alphaScale).toFixed(3)})`;
          ctx2d.lineWidth = isShred ? 2.8 : 2.1;
          ctx2d.beginPath();
          ctx2d.arc(enemy.pos.x, enemy.pos.y, enemy.radius + 7, 0, Math.PI * 2);
          ctx2d.stroke();
        }
      }
      break;
    }
    case 'W': {
      // 1:1 青钟护垣：260 码护友/护塔分盾环 + 220 码敌军减速内环
      const wPrev = computeDuskbellWPreview(hero, latestView.units);
      const wDisabled = wPrev.blockedByControl || !hero.alive || hero.hp <= 0;
      ctx2d.fillStyle = wDisabled
        ? `rgba(239, 68, 68, ${(0.07 * alphaScale).toFixed(3)})`
        : `rgba(45, 212, 191, ${(0.1 * alphaScale).toFixed(3)})`;
      ctx2d.beginPath();
      ctx2d.arc(wPrev.center.x, wPrev.center.y, wPrev.shieldRadius, 0, Math.PI * 2);
      ctx2d.fill();

      ctx2d.strokeStyle = wDisabled
        ? `rgba(248, 113, 113, ${(0.72 * alphaScale).toFixed(3)})`
        : `rgba(153, 246, 228, ${(0.85 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = wDisabled ? 2 : 2.2;
      ctx2d.setLineDash([8, 5]);
      ctx2d.stroke();
      ctx2d.setLineDash([]);

      if (!wDisabled) {
        ctx2d.strokeStyle = `rgba(45, 212, 191, ${(0.55 * alphaScale).toFixed(3)})`;
        ctx2d.lineWidth = 1.6;
        ctx2d.beginPath();
        ctx2d.arc(wPrev.center.x, wPrev.center.y, wPrev.enemySlowRadius, 0, Math.PI * 2);
        ctx2d.stroke();

        const drawShieldLink = (target: UnitState, color: string) => {
          ctx2d.strokeStyle = color;
          ctx2d.lineWidth = 2.4;
          ctx2d.setLineDash([6, 4]);
          ctx2d.beginPath();
          ctx2d.moveTo(hero.pos.x, hero.pos.y);
          ctx2d.lineTo(target.pos.x, target.pos.y);
          ctx2d.stroke();
          ctx2d.setLineDash([]);
          ctx2d.beginPath();
          ctx2d.arc(target.pos.x, target.pos.y, target.radius + 8, 0, Math.PI * 2);
          ctx2d.stroke();
        };

        for (const allyId of wPrev.allyHeroIds) {
          const ally = unitMap.get(allyId);
          if (ally) drawShieldLink(ally, `rgba(142, 242, 255, ${(0.92 * alphaScale).toFixed(3)})`);
        }
        if (wPrev.sharedTowerId !== null) {
          const tower = unitMap.get(wPrev.sharedTowerId);
          if (tower) drawShieldLink(tower, `rgba(242, 184, 75, ${(0.94 * alphaScale).toFixed(3)})`);
        }
        for (const enemyId of wPrev.slowedEnemyIds) {
          const enemy = unitMap.get(enemyId);
          if (!enemy) continue;
          ctx2d.strokeStyle = `rgba(45, 212, 191, ${(0.86 * alphaScale).toFixed(3)})`;
          ctx2d.lineWidth = 2;
          ctx2d.beginPath();
          ctx2d.arc(enemy.pos.x, enemy.pos.y, enemy.radius + 6, 0, Math.PI * 2);
          ctx2d.stroke();
        }
      }
      break;
    }
    case 'E': {
      // 1:1 定音镇魂：360 码施法半径 + 150 码瞬发沉默/拉拢钟印
      const ePrev = computeDuskbellEPreview(hero, worldTarget, latestView.units);
      const eDisabled = !ePrev.unlocked || ePrev.blockedByControl || !hero.alive || hero.hp <= 0;
      ctx2d.strokeStyle = eDisabled
        ? `rgba(248, 113, 113, ${(0.32 * alphaScale).toFixed(3)})`
        : `rgba(153, 246, 228, ${(0.3 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = 1.4;
      ctx2d.setLineDash([5, 7]);
      ctx2d.beginPath();
      ctx2d.arc(hero.pos.x, hero.pos.y, ePrev.range, 0, Math.PI * 2);
      ctx2d.stroke();
      ctx2d.setLineDash([]);

      ctx2d.fillStyle = eDisabled
        ? `rgba(239, 68, 68, ${(0.08 * alphaScale).toFixed(3)})`
        : `rgba(45, 212, 191, ${(0.18 * alphaScale).toFixed(3)})`;
      ctx2d.beginPath();
      ctx2d.arc(ePrev.center.x, ePrev.center.y, ePrev.radius, 0, Math.PI * 2);
      ctx2d.fill();

      ctx2d.strokeStyle = eDisabled
        ? `rgba(248, 113, 113, ${(0.72 * alphaScale).toFixed(3)})`
        : `rgba(153, 246, 228, ${(0.92 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = eDisabled ? 2.0 : 2.4;
      if (eDisabled) ctx2d.setLineDash([8, 6]);
      ctx2d.stroke();
      ctx2d.setLineDash([]);

      if (!eDisabled) {
        // 4 向心聚拢箭头
        for (let k = 0; k < 4; k += 1) {
          const a = (k * Math.PI) / 2;
          const ox = ePrev.center.x + Math.cos(a) * (ePrev.radius - 10);
          const oy = ePrev.center.y + Math.sin(a) * (ePrev.radius - 10);
          const ix = ePrev.center.x + Math.cos(a) * (ePrev.radius - 34);
          const iy = ePrev.center.y + Math.sin(a) * (ePrev.radius - 34);
          ctx2d.strokeStyle = `rgba(255, 243, 209, ${(0.75 * alphaScale).toFixed(3)})`;
          ctx2d.lineWidth = 2;
          ctx2d.beginPath();
          ctx2d.moveTo(ox, oy);
          ctx2d.lineTo(ix, iy);
          ctx2d.stroke();
        }

        for (const enemyId of ePrev.hitEnemyIds) {
          const enemy = unitMap.get(enemyId);
          if (!enemy) continue;
          ctx2d.strokeStyle = `rgba(242, 184, 75, ${(0.95 * alphaScale).toFixed(3)})`;
          ctx2d.lineWidth = 2.6;
          ctx2d.beginPath();
          ctx2d.arc(enemy.pos.x, enemy.pos.y, enemy.radius + 7, 0, Math.PI * 2);
          ctx2d.stroke();
        }
      }
      break;
    }
    case 'R': {
      // 1:1 巨钟镇岳：380 码施法半径 + 230 码眩晕/减伤结界
      const rPrev = computeDuskbellRPreview(hero, worldTarget, latestView.units);
      const rDisabled = !rPrev.unlocked || rPrev.blockedByControl || !hero.alive || hero.hp <= 0;
      ctx2d.strokeStyle = rDisabled
        ? `rgba(248, 113, 113, ${(0.32 * alphaScale).toFixed(3)})`
        : `rgba(153, 246, 228, ${(0.3 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = 1.4;
      ctx2d.setLineDash([5, 7]);
      ctx2d.beginPath();
      ctx2d.arc(hero.pos.x, hero.pos.y, rPrev.range, 0, Math.PI * 2);
      ctx2d.stroke();
      ctx2d.setLineDash([]);

      ctx2d.fillStyle = rDisabled
        ? `rgba(239, 68, 68, ${(0.08 * alphaScale).toFixed(3)})`
        : `rgba(45, 212, 191, ${(0.15 * alphaScale).toFixed(3)})`;
      ctx2d.beginPath();
      ctx2d.arc(rPrev.center.x, rPrev.center.y, rPrev.radius, 0, Math.PI * 2);
      ctx2d.fill();

      ctx2d.strokeStyle = rDisabled
        ? `rgba(248, 113, 113, ${(0.72 * alphaScale).toFixed(3)})`
        : `rgba(242, 184, 75, ${(0.9 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = rDisabled ? 2.0 : 2.6;
      if (rDisabled) ctx2d.setLineDash([8, 6]);
      ctx2d.stroke();
      ctx2d.setLineDash([]);

      if (!rDisabled) {
        ctx2d.strokeStyle = `rgba(153, 246, 228, ${(0.65 * alphaScale).toFixed(3)})`;
        ctx2d.lineWidth = 1.8;
        ctx2d.setLineDash([10, 6]);
        ctx2d.beginPath();
        ctx2d.arc(rPrev.center.x, rPrev.center.y, rPrev.radius * 0.78, 0, Math.PI * 2);
        ctx2d.stroke();
        ctx2d.setLineDash([]);

        for (const enemyId of rPrev.stunnedEnemyIds) {
          const enemy = unitMap.get(enemyId);
          if (!enemy) continue;
          ctx2d.strokeStyle = `rgba(242, 184, 75, ${(0.95 * alphaScale).toFixed(3)})`;
          ctx2d.lineWidth = 2.8;
          ctx2d.beginPath();
          ctx2d.arc(enemy.pos.x, enemy.pos.y, enemy.radius + 8, 0, Math.PI * 2);
          ctx2d.stroke();
        }
        for (const allyId of rPrev.protectedAllyIds) {
          const ally = unitMap.get(allyId);
          if (!ally) continue;
          ctx2d.strokeStyle = `rgba(153, 246, 228, ${(0.92 * alphaScale).toFixed(3)})`;
          ctx2d.lineWidth = 2.4;
          ctx2d.beginPath();
          ctx2d.arc(ally.pos.x, ally.pos.y, ally.radius + 8, 0, Math.PI * 2);
          ctx2d.stroke();
        }
      }
      break;
    }
  }
  ctx2d.restore();
}

function drawDuskbellPredictabilityOverlay(view: SimWorldView, hero: UnitState): void {
  if (hero.heroId !== 'duskbell') {
    return;
  }
  const worldTarget = screenToWorld(mouseScreen);
  const dbSnap = heroSystem.getDuskbellSnapshot(hero.id);

  // 1) Active R「镇垣结界」radial countdown arc + north-rim pill
  if (dbSnap.activeSanctuaries > 0) {
    const sancZone = view.zones.find((z) => z.label === '镇垣结界' && z.sourceId === hero.id);
    if (sancZone) {
      const remSec = Math.max(0.1, dbSnap.sanctuaryRemainingSeconds);
      const totalSec = Math.max(0.1, dbSnap.sanctuaryTotalDurationSeconds || 4.0);
      const ratio = Math.max(0, Math.min(1, remSec / totalSec));
      ctx2d.save();
      ctx2d.strokeStyle = dbSnap.sanctuaryBurstsOnExpire && remSec <= 0.85 ? '#f2b84b' : '#99f6e4';
      ctx2d.lineWidth = 4;
      ctx2d.beginPath();
      ctx2d.arc(
        sancZone.pos.x,
        sancZone.pos.y,
        sancZone.radius + 7,
        -Math.PI / 2,
        -Math.PI / 2 + Math.PI * 2 * ratio,
      );
      ctx2d.stroke();
      ctx2d.restore();

      const rimY = Math.max(camY - VIEW_H * 0.5 + 72, sancZone.pos.y - sancZone.radius + 24);
      const zoneSlowPct = Math.round(DUSKBELL_R_ZONE_SLOW * 100);
      const allyDrPct = Math.round(DUSKBELL_R_ALLY_DR * 100);
      drawOverlayPillLabel(
        `镇垣结界 ${remSec.toFixed(1)}s · 敌-${zoneSlowPct}%速/友-${allyDrPct}%伤${dbSnap.sanctuaryBurstsOnExpire ? '（蓄二震）' : ''}`,
        sancZone.pos.x,
        rimY,
        '#99f6e4',
        'rgba(45, 212, 191, 0.94)',
      );
    }
  }

  if (!hero.alive) {
    return;
  }

  // 2) 克制型 3 格「钟韵」被动节拍条（紧贴血条上方，零光环杂讯）
  const pipCount = dbSnap.maxChimeStacks;
  const pipW = 10;
  const pipH = 4;
  const pipGap = 3;
  const totalW = pipCount * pipW + (pipCount - 1) * pipGap;
  const startX = hero.pos.x - totalW * 0.5;
  const pipY = hero.pos.y - hero.radius - 23;
  ctx2d.save();
  for (let i = 0; i < pipCount; i += 1) {
    const lit = i < dbSnap.chimeStacks;
    ctx2d.fillStyle = lit
      ? dbSnap.chimeStacks >= dbSnap.maxChimeStacks
        ? '#f2b84b'
        : '#2dd4bf'
      : 'rgba(15, 23, 42, 0.85)';
    ctx2d.strokeStyle = lit ? '#99f6e4' : 'rgba(148, 163, 184, 0.5)';
    ctx2d.lineWidth = 1;
    ctx2d.fillRect(startX + i * (pipW + pipGap), pipY, pipW, pipH);
    ctx2d.strokeRect(startX + i * (pipW + pipGap), pipY, pipW, pipH);
  }
  ctx2d.restore();

  // 3) Hover tactical single-pill summaries (1:1 with computeDuskbellQ/W/E/RPreview + viewport safe clamp)
  const clampPillY = (rawY: number) =>
    Math.max(camY - VIEW_H * 0.5 + 80, Math.min(camY + VIEW_H * 0.5 - 32, rawY));
  if (hoveredSkill === 'Q') {
    const qPrev = computeDuskbellQPreview(hero, worldTarget, view.units);
    const label = qPrev.blockedByControl
      ? '受控中 · 无法施放'
      : `鸣铎震波 ${DUSKBELL_Q_RANGE}码 · 命中 ${qPrev.hitEnemyIds.length}敌${qPrev.shredEnemyIds.length > 0 ? ` · 削魔抗 ${qPrev.shredEnemyIds.length}` : ''}`;
    drawOverlayPillLabel(
      label,
      hero.pos.x + qPrev.direction.x * 160,
      clampPillY(hero.pos.y + qPrev.direction.y * 160 - 24),
      qPrev.blockedByControl ? '#fca5a5' : '#99f6e4',
      qPrev.blockedByControl ? 'rgba(239, 68, 68, 0.92)' : 'rgba(45, 212, 191, 0.94)',
    );
  } else if (hoveredSkill === 'W') {
    const wPrev = computeDuskbellWPreview(hero, view.units);
    const parts: string[] = [
      `青钟护垣 ${DUSKBELL_W_RADIUS}码 · 自盾+${Math.round(wPrev.selfShieldAmount)}`,
    ];
    if (wPrev.allyHeroIds.length > 0) {
      parts.push(
        `护友${wPrev.allyHeroIds.length}(+${Math.round(wPrev.sharedAllyShieldAmount)})`,
      );
    }
    if (wPrev.sharedTowerId !== null) {
      parts.push(`护塔分盾+${Math.round(wPrev.sharedTowerShieldAmount)}`);
    }
    parts.push(`减速 ${wPrev.slowedEnemyIds.length}敌(${DUSKBELL_W_ENEMY_SLOW_RADIUS}码)`);
    drawOverlayPillLabel(
      wPrev.blockedByControl ? '受控中 · 无法施放' : parts.join(' · '),
      hero.pos.x,
      clampPillY(hero.pos.y - hero.radius - 42),
      wPrev.blockedByControl ? '#fca5a5' : '#99f6e4',
      wPrev.blockedByControl ? 'rgba(239, 68, 68, 0.92)' : 'rgba(45, 212, 191, 0.94)',
    );
  } else if (hoveredSkill === 'E') {
    const ePrev = computeDuskbellEPreview(hero, worldTarget, view.units);
    if (ePrev.unlocked && !ePrev.blockedByControl) {
      const placedPills: Array<{ x: number; y: number }> = [];
      for (const priorityId of ePrev.priorityInterruptTargetIds) {
        const enemy = view.units.find((u) => u.id === priorityId && u.alive);
        if (!enemy) continue;
        const interruptTag =
          enemy.minionArchetype === 'bomber'
            ? '打断自爆'
            : enemy.minionArchetype === 'healer'
              ? '打断治疗'
              : '禁分裂';
        let pillY = enemy.pos.y - enemy.radius - 26;
        while (
          placedPills.some((p) => Math.abs(p.x - enemy.pos.x) < 62 && Math.abs(p.y - pillY) < 20)
        ) {
          pillY -= 20;
        }
        placedPills.push({ x: enemy.pos.x, y: pillY });
        drawOverlayPillLabel(
          interruptTag,
          enemy.pos.x,
          clampPillY(pillY),
          COLOR_AMBER_GOLD,
          'rgba(242, 184, 75, 0.92)',
        );
      }
    }
    const priorityPart =
      ePrev.priorityInterruptTargetIds.length > 0
        ? ` · 打断 ${ePrev.priorityInterruptTargetIds.length}高危`
        : '';
    const eLabel = !ePrev.unlocked
      ? `定音镇魂 · E 2级解锁（${DUSKBELL_E_RADIUS}码沉默）`
      : ePrev.blockedByControl
        ? '受控中 · 无法施放'
        : `定音镇魂 ${DUSKBELL_E_RADIUS}码${priorityPart} · 沉默 ${ePrev.hitEnemyIds.length}敌 · 聚拢${DUSKBELL_E_PULL_DISTANCE}码`;
    const eBlocked = !ePrev.unlocked || ePrev.blockedByControl;
    drawOverlayPillLabel(
      eLabel,
      ePrev.center.x,
      clampPillY(ePrev.center.y - DUSKBELL_E_RADIUS - 14),
      eBlocked ? '#fca5a5' : '#fde68a',
      eBlocked
        ? 'rgba(239, 68, 68, 0.92)'
        : ePrev.priorityInterruptTargetIds.length > 0
          ? 'rgba(242, 184, 75, 0.94)'
          : 'rgba(45, 212, 191, 0.94)',
    );
  } else if (hoveredSkill === 'R') {
    const rPrev = computeDuskbellRPreview(hero, worldTarget, view.units);
    const rBlocked = !rPrev.unlocked || rPrev.blockedByControl;
    let rLabel: string;
    if (!rPrev.unlocked) {
      rLabel = `巨钟镇岳 · R 6级解锁（${DUSKBELL_R_RADIUS}码镇垣结界）`;
    } else if (rPrev.blockedByControl) {
      rLabel = '受控中 · 无法施放';
    } else {
      const rParts: string[] = [
        `巨钟镇岳 ${DUSKBELL_R_RADIUS}码`,
        `眩晕 ${rPrev.stunnedEnemyIds.length}敌`,
        `8跳总伤约 ${Math.round(rPrev.pulseTotalDamage)}`,
        `庇护 ${rPrev.protectedAllyIds.length}友`,
      ];
      if (rPrev.burstsOnExpire) {
        const shieldNote =
          rPrev.expiryAllyShieldAmount > 0
            ? ` · 护友盾+${Math.round(rPrev.expiryAllyShieldAmount)}`
            : '';
        rParts.push(`12级二震约 ${Math.round(rPrev.expiryBurstDamage)}${shieldNote}`);
      }
      rLabel = rParts.join(' · ');
    }
    drawOverlayPillLabel(
      rLabel,
      rPrev.center.x,
      clampPillY(rPrev.center.y - DUSKBELL_R_RADIUS - 14),
      rBlocked ? '#fca5a5' : '#fde68a',
      rBlocked ? 'rgba(239, 68, 68, 0.92)' : 'rgba(242, 184, 75, 0.94)',
    );
  }
}

function drawWayweaverShapePreview(
  hero: UnitState,
  slot: SkillSlot,
  _aimDir: Vec2,
  alphaScale: number,
  targetPosOverride?: Vec2,
): void {
  const worldTarget = targetPosOverride ?? screenToWorld(mouseScreen);
  const unitMap = new Map<EntityId, UnitState>();
  for (const u of latestView.units) {
    if (u.alive) unitMap.set(u.id, u);
  }
  ctx2d.save();

  switch (slot) {
    case 'Q': {
      // 1:1 经纬缚阵：400 码施法半径 + 135 码禁锢圈 + 命中>=2 敌时 180 码齐袭激励环
      const qPrev = computeWayweaverQPreview(
        hero,
        latestView.units,
        worldTarget,
        latestView.mapWidth,
        latestView.mapHeight,
      );
      const qDisabled = qPrev.blockedByControl || !hero.alive || hero.hp <= 0;
      ctx2d.strokeStyle = qDisabled
        ? `rgba(248, 113, 113, ${(0.32 * alphaScale).toFixed(3)})`
        : `rgba(163, 230, 53, ${(0.28 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = 1.4;
      ctx2d.setLineDash([5, 7]);
      ctx2d.beginPath();
      ctx2d.arc(hero.pos.x, hero.pos.y, WAYWEAVER_Q_RANGE, 0, Math.PI * 2);
      ctx2d.stroke();
      ctx2d.setLineDash([]);

      if (!qDisabled && qPrev.willTriggerRally) {
        ctx2d.strokeStyle = `rgba(236, 252, 203, ${(0.62 * alphaScale).toFixed(3)})`;
        ctx2d.lineWidth = 1.8;
        ctx2d.setLineDash([8, 5]);
        ctx2d.beginPath();
        ctx2d.arc(qPrev.center.x, qPrev.center.y, qPrev.rallyRadius, 0, Math.PI * 2);
        ctx2d.stroke();
        ctx2d.setLineDash([]);
      }

      ctx2d.fillStyle = qDisabled
        ? `rgba(239, 68, 68, ${(0.07 * alphaScale).toFixed(3)})`
        : `rgba(163, 230, 53, ${(0.18 * alphaScale).toFixed(3)})`;
      ctx2d.beginPath();
      ctx2d.arc(qPrev.center.x, qPrev.center.y, qPrev.radius, 0, Math.PI * 2);
      ctx2d.fill();

      ctx2d.strokeStyle = qDisabled
        ? `rgba(248, 113, 113, ${(0.72 * alphaScale).toFixed(3)})`
        : `rgba(236, 252, 203, ${(0.92 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = qDisabled ? 2 : 2.4;
      if (qDisabled) ctx2d.setLineDash([8, 6]);
      ctx2d.stroke();
      ctx2d.setLineDash([]);

      if (!qDisabled) {
        // 十字经纬刻度线
        ctx2d.strokeStyle = `rgba(163, 230, 53, ${(0.55 * alphaScale).toFixed(3)})`;
        ctx2d.lineWidth = 1.4;
        ctx2d.beginPath();
        ctx2d.moveTo(qPrev.center.x - qPrev.radius * 0.72, qPrev.center.y);
        ctx2d.lineTo(qPrev.center.x + qPrev.radius * 0.72, qPrev.center.y);
        ctx2d.moveTo(qPrev.center.x, qPrev.center.y - qPrev.radius * 0.72);
        ctx2d.lineTo(qPrev.center.x, qPrev.center.y + qPrev.radius * 0.72);
        ctx2d.stroke();

        for (const enemyId of qPrev.hitEnemyIds) {
          const enemy = unitMap.get(enemyId);
          if (!enemy) continue;
          ctx2d.strokeStyle = `rgba(242, 184, 75, ${(0.95 * alphaScale).toFixed(3)})`;
          ctx2d.lineWidth = 2.6;
          ctx2d.beginPath();
          ctx2d.arc(enemy.pos.x, enemy.pos.y, enemy.radius + 7, 0, Math.PI * 2);
          ctx2d.stroke();
        }
        for (const allyId of qPrev.rallyAllyIds) {
          const ally = unitMap.get(allyId);
          if (!ally) continue;
          ctx2d.strokeStyle = `rgba(236, 252, 203, ${(0.9 * alphaScale).toFixed(3)})`;
          ctx2d.lineWidth = 2.2;
          ctx2d.beginPath();
          ctx2d.arc(ally.pos.x, ally.pos.y, ally.radius + 7, 0, Math.PI * 2);
          ctx2d.stroke();
        }
      }
      break;
    }
    case 'W': {
      // 1:1 巡路策旗：420 码施法半径 + 185 码策旗领域（友军/友塔增益 + 空/重甲破甲）
      const wPrev = computeWayweaverWPreview(
        hero,
        latestView.units,
        worldTarget,
        latestView.mapWidth,
        latestView.mapHeight,
      );
      const wDisabled = wPrev.blockedByControl || !hero.alive || hero.hp <= 0;
      ctx2d.strokeStyle = wDisabled
        ? `rgba(248, 113, 113, ${(0.32 * alphaScale).toFixed(3)})`
        : `rgba(163, 230, 53, ${(0.28 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = 1.4;
      ctx2d.setLineDash([5, 7]);
      ctx2d.beginPath();
      ctx2d.arc(hero.pos.x, hero.pos.y, WAYWEAVER_W_RANGE, 0, Math.PI * 2);
      ctx2d.stroke();
      ctx2d.setLineDash([]);

      ctx2d.fillStyle = wDisabled
        ? `rgba(239, 68, 68, ${(0.07 * alphaScale).toFixed(3)})`
        : `rgba(163, 230, 53, ${(0.14 * alphaScale).toFixed(3)})`;
      ctx2d.beginPath();
      ctx2d.arc(wPrev.center.x, wPrev.center.y, wPrev.radius, 0, Math.PI * 2);
      ctx2d.fill();

      ctx2d.strokeStyle = wDisabled
        ? `rgba(248, 113, 113, ${(0.72 * alphaScale).toFixed(3)})`
        : `rgba(236, 252, 203, ${(0.88 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = wDisabled ? 2 : 2.4;
      if (wDisabled) ctx2d.setLineDash([8, 6]);
      ctx2d.stroke();
      ctx2d.setLineDash([]);

      if (!wDisabled) {
        for (const towerId of wPrev.allyTowerIds) {
          const tower = unitMap.get(towerId);
          if (!tower) continue;
          ctx2d.strokeStyle = `rgba(242, 184, 75, ${(0.95 * alphaScale).toFixed(3)})`;
          ctx2d.lineWidth = 2.8;
          ctx2d.beginPath();
          ctx2d.arc(tower.pos.x, tower.pos.y, tower.radius + 9, 0, Math.PI * 2);
          ctx2d.stroke();
        }
        for (const allyId of wPrev.allyUnitIds) {
          const ally = unitMap.get(allyId);
          if (!ally) continue;
          ctx2d.strokeStyle = `rgba(236, 252, 203, ${(0.9 * alphaScale).toFixed(3)})`;
          ctx2d.lineWidth = 2.2;
          ctx2d.beginPath();
          ctx2d.arc(ally.pos.x, ally.pos.y, ally.radius + 7, 0, Math.PI * 2);
          ctx2d.stroke();
        }
        const shredSet = new Set(wPrev.armorShredEnemyIds);
        for (const enemyId of wPrev.hitEnemyIds) {
          const enemy = unitMap.get(enemyId);
          if (!enemy) continue;
          const isShred = shredSet.has(enemyId);
          ctx2d.strokeStyle = isShred
            ? `rgba(242, 184, 75, ${(0.95 * alphaScale).toFixed(3)})`
            : `rgba(163, 230, 53, ${(0.85 * alphaScale).toFixed(3)})`;
          ctx2d.lineWidth = isShred ? 2.8 : 2.0;
          ctx2d.beginPath();
          ctx2d.arc(enemy.pos.x, enemy.pos.y, enemy.radius + 6, 0, Math.PI * 2);
          ctx2d.stroke();
        }
      }
      break;
    }
    case 'E': {
      // 1:1 折纬牵引：460×130 廊道 + 垂直向中轴聚拢提示
      const ePrev = computeWayweaverEPreview(
        hero,
        latestView.units,
        worldTarget,
        latestView.mapWidth,
        latestView.mapHeight,
      );
      const eDisabled = !ePrev.unlocked || ePrev.blockedByControl || !hero.alive || hero.hp <= 0;
      const ang = Math.atan2(ePrev.direction.y, ePrev.direction.x);
      ctx2d.save();
      ctx2d.translate(ePrev.start.x, ePrev.start.y);
      ctx2d.rotate(ang);
      ctx2d.fillStyle = eDisabled
        ? `rgba(239, 68, 68, ${(0.08 * alphaScale).toFixed(3)})`
        : `rgba(163, 230, 53, ${(0.16 * alphaScale).toFixed(3)})`;
      ctx2d.fillRect(0, -ePrev.halfWidth, ePrev.range, ePrev.halfWidth * 2);
      ctx2d.strokeStyle = eDisabled
        ? `rgba(248, 113, 113, ${(0.72 * alphaScale).toFixed(3)})`
        : `rgba(236, 252, 203, ${(0.88 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = eDisabled ? 2.0 : 2.2;
      if (eDisabled) ctx2d.setLineDash([8, 6]);
      ctx2d.strokeRect(0, -ePrev.halfWidth, ePrev.range, ePrev.halfWidth * 2);
      ctx2d.setLineDash([]);

      if (!eDisabled) {
        // 中心纬线与向内牵引短矢
        ctx2d.strokeStyle = `rgba(242, 184, 75, ${(0.75 * alphaScale).toFixed(3)})`;
        ctx2d.lineWidth = 1.6;
        ctx2d.setLineDash([8, 6]);
        ctx2d.beginPath();
        ctx2d.moveTo(0, 0);
        ctx2d.lineTo(ePrev.range, 0);
        ctx2d.stroke();
        ctx2d.setLineDash([]);
        for (const frac of [0.25, 0.5, 0.75]) {
          const lx = ePrev.range * frac;
          ctx2d.strokeStyle = `rgba(236, 252, 203, ${(0.7 * alphaScale).toFixed(3)})`;
          ctx2d.lineWidth = 1.8;
          ctx2d.beginPath();
          ctx2d.moveTo(lx, -ePrev.halfWidth + 8);
          ctx2d.lineTo(lx, -14);
          ctx2d.moveTo(lx, ePrev.halfWidth - 8);
          ctx2d.lineTo(lx, 14);
          ctx2d.stroke();
        }
      }
      ctx2d.restore();

      if (!eDisabled) {
        const pullSet = new Set(ePrev.pullableEnemyIds);
        for (const enemyId of ePrev.hitEnemyIds) {
          const enemy = unitMap.get(enemyId);
          if (!enemy) continue;
          const canPull = pullSet.has(enemyId);
          ctx2d.strokeStyle = canPull
            ? `rgba(242, 184, 75, ${(0.95 * alphaScale).toFixed(3)})`
            : `rgba(163, 230, 53, ${(0.82 * alphaScale).toFixed(3)})`;
          ctx2d.lineWidth = canPull ? 2.6 : 2.0;
          ctx2d.beginPath();
          ctx2d.arc(enemy.pos.x, enemy.pos.y, enemy.radius + 7, 0, Math.PI * 2);
          ctx2d.stroke();
        }
        for (const pull of ePrev.pullPreviews) {
          ctx2d.strokeStyle = `rgba(242, 184, 75, ${(0.9 * alphaScale).toFixed(3)})`;
          ctx2d.lineWidth = 2.0;
          ctx2d.setLineDash([4, 3]);
          ctx2d.beginPath();
          ctx2d.moveTo(pull.fromPos.x, pull.fromPos.y);
          ctx2d.lineTo(pull.toPos.x, pull.toPos.y);
          ctx2d.stroke();
          ctx2d.setLineDash([]);
          ctx2d.fillStyle = `rgba(253, 230, 138, ${(0.92 * alphaScale).toFixed(3)})`;
          ctx2d.beginPath();
          ctx2d.arc(pull.toPos.x, pull.toPos.y, 4, 0, Math.PI * 2);
          ctx2d.fill();
        }
      }
      break;
    }
    case 'R': {
      // 1:1 天枢驰援阵：920 码跨路施法半径 + 240 码落阵（定身+双抗削减+友军/友塔攻速阵）
      const rPrev = computeWayweaverRPreview(
        hero,
        latestView.units,
        worldTarget,
        latestView.mapWidth,
        latestView.mapHeight,
      );
      const rDisabled = !rPrev.unlocked || rPrev.blockedByControl || !hero.alive || hero.hp <= 0;
      ctx2d.strokeStyle = rDisabled
        ? `rgba(248, 113, 113, ${(0.3 * alphaScale).toFixed(3)})`
        : `rgba(163, 230, 53, ${(0.24 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = 1.5;
      ctx2d.setLineDash([7, 9]);
      ctx2d.beginPath();
      ctx2d.arc(hero.pos.x, hero.pos.y, rPrev.range, 0, Math.PI * 2);
      ctx2d.stroke();
      ctx2d.setLineDash([]);

      ctx2d.fillStyle = rDisabled
        ? `rgba(239, 68, 68, ${(0.08 * alphaScale).toFixed(3)})`
        : `rgba(163, 230, 53, ${(0.15 * alphaScale).toFixed(3)})`;
      ctx2d.beginPath();
      ctx2d.arc(rPrev.center.x, rPrev.center.y, rPrev.radius, 0, Math.PI * 2);
      ctx2d.fill();

      ctx2d.strokeStyle = rDisabled
        ? `rgba(248, 113, 113, ${(0.72 * alphaScale).toFixed(3)})`
        : `rgba(242, 184, 75, ${(0.92 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = rDisabled ? 2.0 : 2.8;
      if (rDisabled) ctx2d.setLineDash([8, 6]);
      ctx2d.stroke();
      ctx2d.setLineDash([]);

      if (!rDisabled) {
        ctx2d.strokeStyle = `rgba(236, 252, 203, ${(0.72 * alphaScale).toFixed(3)})`;
        ctx2d.lineWidth = 1.8;
        ctx2d.setLineDash([10, 6]);
        ctx2d.beginPath();
        ctx2d.arc(rPrev.center.x, rPrev.center.y, rPrev.radius * 0.72, 0, Math.PI * 2);
        ctx2d.stroke();
        ctx2d.setLineDash([]);

        for (const enemyId of rPrev.hitEnemyIds) {
          const enemy = unitMap.get(enemyId);
          if (!enemy) continue;
          ctx2d.strokeStyle = `rgba(242, 184, 75, ${(0.95 * alphaScale).toFixed(3)})`;
          ctx2d.lineWidth = 2.8;
          ctx2d.beginPath();
          ctx2d.arc(enemy.pos.x, enemy.pos.y, enemy.radius + 8, 0, Math.PI * 2);
          ctx2d.stroke();
        }
        for (const towerId of rPrev.allyTowerIds) {
          const tower = unitMap.get(towerId);
          if (!tower) continue;
          ctx2d.strokeStyle = `rgba(236, 252, 203, ${(0.95 * alphaScale).toFixed(3)})`;
          ctx2d.lineWidth = 2.8;
          ctx2d.beginPath();
          ctx2d.arc(tower.pos.x, tower.pos.y, tower.radius + 10, 0, Math.PI * 2);
          ctx2d.stroke();
        }
        for (const allyId of rPrev.allyUnitIds) {
          const ally = unitMap.get(allyId);
          if (!ally) continue;
          ctx2d.strokeStyle = `rgba(163, 230, 53, ${(0.92 * alphaScale).toFixed(3)})`;
          ctx2d.lineWidth = 2.4;
          ctx2d.beginPath();
          ctx2d.arc(ally.pos.x, ally.pos.y, ally.radius + 8, 0, Math.PI * 2);
          ctx2d.stroke();
        }
      }
      break;
    }
  }
  ctx2d.restore();
}

function drawWayweaverPredictabilityOverlay(view: SimWorldView, hero: UnitState): void {
  if (hero.heroId !== 'wayweaver') {
    return;
  }
  const worldTarget = screenToWorld(mouseScreen);
  const wwSnap = heroSystem.getWayweaverSnapshot(hero.id, hero.alive);

  // 1) Active W「巡路策旗」countdown ring + pill
  if (wwSnap.bannerActive && wwSnap.bannerPos) {
    const remSec = Math.max(0.1, wwSnap.bannerRemainingSeconds);
    const totalSec = Math.max(0.1, wwSnap.bannerTotalDurationSeconds || 5.0);
    const ratio = Math.max(0, Math.min(1, remSec / totalSec));
    ctx2d.save();
    ctx2d.strokeStyle = '#a3e635';
    ctx2d.lineWidth = 3.5;
    ctx2d.beginPath();
    ctx2d.arc(
      wwSnap.bannerPos.x,
      wwSnap.bannerPos.y,
      WAYWEAVER_W_RADIUS + 6,
      -Math.PI / 2,
      -Math.PI / 2 + Math.PI * 2 * ratio,
    );
    ctx2d.stroke();
    ctx2d.restore();

    const rimY = Math.max(camY - VIEW_H * 0.5 + 72, wwSnap.bannerPos.y - WAYWEAVER_W_RADIUS + 20);
    drawOverlayPillLabel(
      `巡路策旗 ${remSec.toFixed(1)}s · 友塔+${Math.round(WAYWEAVER_W_TOWER_AS * 100)}%攻速`,
      wwSnap.bannerPos.x,
      rimY,
      '#ecfccb',
      'rgba(163, 230, 53, 0.92)',
    );
  }

  // 2) Active R「天枢驰援阵」radial countdown ring + pill
  if (wwSnap.activeArrays > 0) {
    const arrZone = view.zones.find((z) => z.label === '天枢驰援阵' && z.sourceId === hero.id);
    if (arrZone) {
      const remSec = Math.max(0.1, wwSnap.arrayRemainingSeconds);
      const totalSec = Math.max(0.1, wwSnap.arrayTotalDurationSeconds || 4.5);
      const ratio = Math.max(0, Math.min(1, remSec / totalSec));
      ctx2d.save();
      ctx2d.strokeStyle = wwSnap.arrayBurstsOnExpire && remSec <= 0.85 ? '#f2b84b' : '#ecfccb';
      ctx2d.lineWidth = 4;
      ctx2d.beginPath();
      ctx2d.arc(
        arrZone.pos.x,
        arrZone.pos.y,
        arrZone.radius + 7,
        -Math.PI / 2,
        -Math.PI / 2 + Math.PI * 2 * ratio,
      );
      ctx2d.stroke();
      ctx2d.restore();

      const rimY = Math.max(camY - VIEW_H * 0.5 + 72, arrZone.pos.y - arrZone.radius + 24);
      drawOverlayPillLabel(
        `天枢驰援阵 ${remSec.toFixed(1)}s${wwSnap.arrayBurstsOnExpire ? '（蓄归枢余震）' : ''}`,
        arrZone.pos.x,
        rimY,
        '#fde68a',
        'rgba(163, 230, 53, 0.94)',
      );
    }
  }

  if (!hero.alive) {
    return;
  }

  // 3) 克制型 4 格「经纬余脉·织星梭」节奏条（满 4 或施法后亮起玉辉金边）
  const pipCount = wwSnap.attacksPerShuttle;
  const pipW = 8;
  const pipH = 4;
  const pipGap = 3;
  const totalW = pipCount * pipW + (pipCount - 1) * pipGap;
  const startX = hero.pos.x - totalW * 0.5;
  const pipY = hero.pos.y - hero.radius - 23;
  ctx2d.save();
  for (let i = 0; i < pipCount; i += 1) {
    const lit = wwSnap.shuttleReady || i < wwSnap.attacksTowardShuttle;
    ctx2d.fillStyle = wwSnap.shuttleReady
      ? '#f2b84b'
      : lit
        ? '#a3e635'
        : 'rgba(15, 23, 42, 0.85)';
    ctx2d.strokeStyle = lit ? '#ecfccb' : 'rgba(148, 163, 184, 0.5)';
    ctx2d.lineWidth = 1;
    ctx2d.fillRect(startX + i * (pipW + pipGap), pipY, pipW, pipH);
    ctx2d.strokeRect(startX + i * (pipW + pipGap), pipY, pipW, pipH);
  }
  ctx2d.restore();

  // 4) Hover tactical single-pill summaries (1:1 with computeWayweaverQ/W/E/RPreview)
  const clampPillY = (rawY: number) =>
    Math.max(camY - VIEW_H * 0.5 + 80, Math.min(camY + VIEW_H * 0.5 - 32, rawY));
  if (hoveredSkill === 'Q') {
    const qPrev = computeWayweaverQPreview(
      hero,
      view.units,
      worldTarget,
      view.mapWidth,
      view.mapHeight,
    );
    const rallyTail = qPrev.willTriggerRally
      ? ` · 齐袭激励 ${qPrev.rallyAllyIds.length}友`
      : qPrev.hitEnemyIds.length > 0 && qPrev.rallyShortfall > 0
        ? `（差${qPrev.rallyShortfall}敌齐袭）`
        : '';
    const label = qPrev.blockedByControl
      ? '受控中 · 无法施放'
      : `经纬缚阵 ${WAYWEAVER_Q_RADIUS}码 · 禁锢 ${qPrev.hitEnemyIds.length}敌${rallyTail}`;
    drawOverlayPillLabel(
      label,
      qPrev.center.x,
      clampPillY(qPrev.center.y - WAYWEAVER_Q_RADIUS - 14),
      qPrev.blockedByControl ? '#fca5a5' : '#ecfccb',
      qPrev.blockedByControl ? 'rgba(239, 68, 68, 0.92)' : 'rgba(163, 230, 53, 0.94)',
    );
  } else if (hoveredSkill === 'W') {
    const wPrev = computeWayweaverWPreview(
      hero,
      view.units,
      worldTarget,
      view.mapWidth,
      view.mapHeight,
    );
    const parts: string[] = [
      `巡路策旗 ${WAYWEAVER_W_RADIUS}码`,
      `命中 ${wPrev.hitEnemyIds.length}敌`,
    ];
    if (wPrev.allyUnitIds.length > 0) parts.push(`增幅 ${wPrev.allyUnitIds.length}友`);
    if (wPrev.allyTowerIds.length > 0) {
      parts.push(`友塔+${Math.round(WAYWEAVER_W_TOWER_AS * 100)}%攻速`);
    }
    if (wPrev.armorShredEnemyIds.length > 0) {
      parts.push(`破甲 ${wPrev.armorShredEnemyIds.length}空/重`);
    }
    drawOverlayPillLabel(
      wPrev.blockedByControl ? '受控中 · 无法施放' : parts.join(' · '),
      wPrev.center.x,
      clampPillY(wPrev.center.y - WAYWEAVER_W_RADIUS - 14),
      wPrev.blockedByControl ? '#fca5a5' : '#ecfccb',
      wPrev.blockedByControl ? 'rgba(239, 68, 68, 0.92)' : 'rgba(163, 230, 53, 0.94)',
    );
  } else if (hoveredSkill === 'E') {
    const ePrev = computeWayweaverEPreview(
      hero,
      view.units,
      worldTarget,
      view.mapWidth,
      view.mapHeight,
    );
    const eLabel = !ePrev.unlocked
      ? `折纬牵引 · E 2级解锁（${WAYWEAVER_E_RANGE}码牵引廊道）`
      : ePrev.blockedByControl
        ? '受控中 · 无法施放'
        : `折纬牵引 ${WAYWEAVER_E_RANGE}码 · 命中 ${ePrev.hitEnemyIds.length}敌 · 拉拢 ${ePrev.pullPreviews.length}敌`;
    const eBlocked = !ePrev.unlocked || ePrev.blockedByControl;
    drawOverlayPillLabel(
      eLabel,
      hero.pos.x + ePrev.direction.x * 190,
      clampPillY(hero.pos.y + ePrev.direction.y * 190 - 24),
      eBlocked ? '#fca5a5' : '#fde68a',
      eBlocked ? 'rgba(239, 68, 68, 0.92)' : 'rgba(163, 230, 53, 0.94)',
    );
  } else if (hoveredSkill === 'R') {
    const rPrev = computeWayweaverRPreview(
      hero,
      view.units,
      worldTarget,
      view.mapWidth,
      view.mapHeight,
    );
    const rBlocked = !rPrev.unlocked || rPrev.blockedByControl;
    let rLabel: string;
    if (!rPrev.unlocked) {
      rLabel = `天枢驰援阵 · R 6级解锁（${WAYWEAVER_R_RANGE}码跨路驰援）`;
    } else if (rPrev.blockedByControl) {
      rLabel = '受控中 · 无法施放';
    } else {
      const rParts: string[] = [
        `天枢驰援阵 ${WAYWEAVER_R_RADIUS}码`,
        `定身 ${rPrev.hitEnemyIds.length}敌`,
        `4跳总伤约 ${Math.round(rPrev.pulseTotalDamage)}`,
        `增幅 ${rPrev.allyUnitIds.length}友/${rPrev.allyTowerIds.length}塔`,
      ];
      if (rPrev.burstsOnExpire) {
        rParts.push(`12级再震约 ${Math.round(rPrev.expiryBurstDamage)}`);
      }
      rLabel = rParts.join(' · ');
    }
    drawOverlayPillLabel(
      rLabel,
      rPrev.center.x,
      clampPillY(rPrev.center.y - WAYWEAVER_R_RADIUS - 14),
      rBlocked ? '#fca5a5' : '#fde68a',
      rBlocked ? 'rgba(239, 68, 68, 0.92)' : 'rgba(242, 184, 75, 0.94)',
    );
  }
}

function drawSkillShapePreview(
  hero: UnitState,
  heroId: ShowcaseHeroId,
  slot: SkillSlot,
  aimDir: Vec2,
  alphaScale: number,
  isQ2Override?: boolean,
  targetPosOverride?: Vec2,
): void {
  if (heroId === 'ironwall') {
    drawIronwallShapePreview(hero, slot, aimDir, alphaScale, targetPosOverride);
    return;
  }
  if (heroId === 'duskbell') {
    drawDuskbellShapePreview(hero, slot, aimDir, alphaScale, targetPosOverride);
    return;
  }
  if (heroId === 'wayweaver') {
    drawWayweaverShapePreview(hero, slot, aimDir, alphaScale, targetPosOverride);
    return;
  }
  if (heroId === 'tidebreaker') {
    drawTidebreakerShapePreview(hero, slot, aimDir, alphaScale, isQ2Override, targetPosOverride);
    return;
  }
  if (heroId === 'nightswallow') {
    drawNightswallowShapePreview(hero, slot, aimDir, alphaScale, targetPosOverride);
    return;
  }
  if (heroId === 'starspark') {
    drawStarsparkShapePreview(hero, slot, aimDir, alphaScale, targetPosOverride);
    return;
  }
  if (heroId === 'lanternkeeper') {
    drawLanternkeeperShapePreview(hero, slot, aimDir, alphaScale, targetPosOverride);
    return;
  }

  const worldTarget = targetPosOverride ?? {
    x: hero.pos.x + aimDir.x * 360,
    y: hero.pos.y + aimDir.y * 360,
  };
  const playBounds = getM0PlayBounds(latestView);
  const unitMap = new Map<EntityId, UnitState>();
  for (const u of latestView.units) {
    if (u.alive) unitMap.set(u.id, u);
  }
  ctx2d.save();
  switch (slot) {
    case 'Q': {
      // 疾羽齐射：1:1 5 箭扇形（与 computeWindplumeQPreview 精确同步）+ 多箭命中敌军锁环
      const qPrev = computeWindplumeQPreview(hero, latestView.units, worldTarget);
      const ang = Math.atan2(qPrev.aimDir.y, qPrev.aimDir.x);
      const spread = (24 * Math.PI) / 180;
      const qDisabled = !qPrev.canCast || qPrev.blockedByControl;
      const fillRgb = qDisabled ? '239, 68, 68' : '74, 222, 128';
      const strokeRgb = qDisabled ? '248, 113, 113' : '74, 222, 128';

      ctx2d.fillStyle = `rgba(${fillRgb}, ${(0.1 * alphaScale).toFixed(3)})`;
      ctx2d.beginPath();
      ctx2d.moveTo(qPrev.origin.x, qPrev.origin.y);
      ctx2d.arc(qPrev.origin.x, qPrev.origin.y, qPrev.range, ang - spread, ang + spread);
      ctx2d.closePath();
      ctx2d.fill();

      ctx2d.strokeStyle = `rgba(${strokeRgb}, ${(0.78 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = 2;
      ctx2d.setLineDash([8, 6]);
      ctx2d.beginPath();
      ctx2d.arc(qPrev.origin.x, qPrev.origin.y, qPrev.range, ang - spread, ang + spread);
      ctx2d.stroke();
      ctx2d.setLineDash([]);

      for (let idx = 0; idx < qPrev.rayDirs.length; idx += 1) {
        const ray = qPrev.rayDirs[idx]!;
        ctx2d.strokeStyle = `rgba(255, 243, 209, ${(0.44 * alphaScale).toFixed(3)})`;
        ctx2d.lineWidth = idx === 2 ? 2 : 1.3;
        ctx2d.beginPath();
        ctx2d.moveTo(qPrev.origin.x + ray.x * 24, qPrev.origin.y + ray.y * 24);
        ctx2d.lineTo(qPrev.origin.x + ray.x * qPrev.range, qPrev.origin.y + ray.y * qPrev.range);
        ctx2d.stroke();
      }

      if (!qDisabled) {
        for (const hit of qPrev.targetHits) {
          const enemy = unitMap.get(hit.targetId);
          if (!enemy) continue;
          const multi = hit.arrowCount >= 2;
          ctx2d.strokeStyle = multi
            ? `rgba(242, 184, 75, ${(0.95 * alphaScale).toFixed(3)})`
            : `rgba(74, 222, 128, ${(0.88 * alphaScale).toFixed(3)})`;
          ctx2d.lineWidth = multi ? 2.5 : 1.8;
          ctx2d.beginPath();
          ctx2d.arc(enemy.pos.x, enemy.pos.y, enemy.radius + (multi ? 8 : 5), 0, Math.PI * 2);
          ctx2d.stroke();
        }
      }
      break;
    }
    case 'W': {
      // 回风踏步（F）：1:1 playBounds 裁剪滑步终点 + 125 码起点气旋 + 击退落点箭头 + 落地 +45 射程虚环
      const wPrev = computeWindplumeWPreview(
        hero,
        latestView.units,
        worldTarget,
        latestView.mapWidth,
        latestView.mapHeight,
        playBounds,
      );
      const isBlocked = !wPrev.canCast || wPrev.blockedByRoot || wPrev.blockedByControl;
      const fillRgb = isBlocked ? '239, 68, 68' : '74, 222, 128';
      const strokeRgb = isBlocked ? '248, 113, 113' : '74, 222, 128';

      ctx2d.fillStyle = `rgba(${fillRgb}, ${(0.09 * alphaScale).toFixed(3)})`;
      ctx2d.beginPath();
      ctx2d.arc(wPrev.startPos.x, wPrev.startPos.y, wPrev.cycloneRadius, 0, Math.PI * 2);
      ctx2d.fill();
      ctx2d.strokeStyle = `rgba(${strokeRgb}, ${(0.76 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = 2;
      ctx2d.setLineDash([10, 6]);
      ctx2d.stroke();

      // Clamped dash trajectory from startPos -> endPos
      ctx2d.strokeStyle = isBlocked
        ? `rgba(248, 113, 113, ${(0.85 * alphaScale).toFixed(3)})`
        : `rgba(255, 243, 209, ${(0.88 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = 2.4;
      ctx2d.setLineDash([7, 5]);
      ctx2d.beginPath();
      ctx2d.moveTo(wPrev.startPos.x, wPrev.startPos.y);
      ctx2d.lineTo(wPrev.endPos.x, wPrev.endPos.y);
      ctx2d.stroke();
      ctx2d.setLineDash([]);

      // Faint boosted +45 attack range circle centered at dash landing spot
      if (!isBlocked) {
        ctx2d.strokeStyle = `rgba(134, 239, 172, ${(0.34 * alphaScale).toFixed(3)})`;
        ctx2d.lineWidth = 1.4;
        ctx2d.setLineDash([6, 6]);
        ctx2d.beginPath();
        ctx2d.arc(wPrev.endPos.x, wPrev.endPos.y, wPrev.boostedAttackRange, 0, Math.PI * 2);
        ctx2d.stroke();
        ctx2d.setLineDash([]);
      }

      // Landing marker
      ctx2d.fillStyle = `rgba(${strokeRgb}, ${(0.92 * alphaScale).toFixed(3)})`;
      ctx2d.beginPath();
      ctx2d.arc(wPrev.endPos.x, wPrev.endPos.y, 7, 0, Math.PI * 2);
      ctx2d.fill();

      // Knockback destination arrows for nearby divers (skip when blocked)
      if (!isBlocked) {
        for (const kb of wPrev.knockbackPreviews) {
          const kdx = kb.toPos.x - kb.fromPos.x;
          const kdy = kb.toPos.y - kb.fromPos.y;
          const kd = Math.hypot(kdx, kdy);
          if (kd < 6) continue;
          ctx2d.strokeStyle = `rgba(187, 247, 208, ${(0.85 * alphaScale).toFixed(3)})`;
          ctx2d.lineWidth = 2;
          ctx2d.setLineDash([5, 4]);
          ctx2d.beginPath();
          ctx2d.moveTo(kb.fromPos.x, kb.fromPos.y);
          ctx2d.lineTo(kb.toPos.x, kb.toPos.y);
          ctx2d.stroke();
          ctx2d.setLineDash([]);
          const kAng = Math.atan2(kdy, kdx);
          ctx2d.save();
          ctx2d.translate(kb.toPos.x, kb.toPos.y);
          ctx2d.rotate(kAng);
          ctx2d.fillStyle = `rgba(187, 247, 208, ${(0.95 * alphaScale).toFixed(3)})`;
          ctx2d.beginPath();
          ctx2d.moveTo(5, 0);
          ctx2d.lineTo(-4, -3.5);
          ctx2d.lineTo(-4, 3.5);
          ctx2d.closePath();
          ctx2d.fill();
          ctx2d.restore();
        }
      }
      break;
    }
    case 'E': {
      // 猎风印羽：1:1 真实普攻触达半径 + 对空/攻城车金钻破甲高亮 + 满额高血菱形标注
      const ePrev = computeWindplumeEPreview(hero, latestView.units);
      const eDisabled = !ePrev.canCast || !ePrev.unlocked || ePrev.blockedByControl;
      const specialSet = new Set(ePrev.specialPenTargetIds);
      const capSet = new Set(ePrev.highHpCapTargetIds);
      ctx2d.strokeStyle = eDisabled
        ? `rgba(248, 113, 113, ${(0.72 * alphaScale).toFixed(3)})`
        : `rgba(242, 184, 75, ${(0.76 * alphaScale).toFixed(3)})`;
      ctx2d.lineWidth = 2;
      ctx2d.setLineDash([6, 6]);
      ctx2d.beginPath();
      ctx2d.arc(hero.pos.x, hero.pos.y, ePrev.attackRange, 0, Math.PI * 2);
      ctx2d.stroke();
      ctx2d.setLineDash([]);
      if (!eDisabled) {
        drawFourPointStar(hero.pos.x, hero.pos.y, hero.radius + 18, hero.radius + 9, elapsedTime * 1.4);
        ctx2d.strokeStyle = `rgba(255, 243, 209, ${(0.68 * alphaScale).toFixed(3)})`;
        ctx2d.stroke();

        for (const tid of ePrev.inRangeTargetIds) {
          const u = unitMap.get(tid);
          if (!u) continue;
          const isSpecial = specialSet.has(tid);
          const isCap = capSet.has(tid);
          ctx2d.strokeStyle = isSpecial
            ? `rgba(242, 184, 75, ${(0.95 * alphaScale).toFixed(3)})`
            : isCap
              ? `rgba(187, 247, 208, ${(0.88 * alphaScale).toFixed(3)})`
              : `rgba(74, 222, 128, ${(0.68 * alphaScale).toFixed(3)})`;
          ctx2d.lineWidth = isSpecial ? 2.4 : 1.6;
          drawRegularPoly(u.pos.x, u.pos.y, u.radius + (isSpecial ? 9 : 6), 4, Math.PI / 4);
          ctx2d.stroke();
        }
      }
      break;
    }
    case 'R': {
      // 长风贯岳：1:1 860×140 穿透走廊 + 450 码远狙 +20% 分界线 + 目标/远狙钻锁 + 12 级顺风带流线
      const rPrev = computeWindplumeRPreview(hero, latestView.units, worldTarget);
      const rDisabled = !rPrev.canCast || !rPrev.unlocked || rPrev.blockedByControl;
      const ang = Math.atan2(rPrev.aimDir.y, rPrev.aimDir.x);
      const bonusSet = new Set(rPrev.bonusTargetIds);

      ctx2d.save();
      ctx2d.translate(rPrev.origin.x, rPrev.origin.y);
      ctx2d.rotate(ang);
      if (rDisabled) {
        ctx2d.fillStyle = `rgba(239, 68, 68, ${(0.08 * alphaScale).toFixed(3)})`;
        ctx2d.fillRect(0, -rPrev.halfWidth, rPrev.range, rPrev.halfWidth * 2);
        ctx2d.strokeStyle = `rgba(248, 113, 113, ${(0.72 * alphaScale).toFixed(3)})`;
        ctx2d.lineWidth = 2;
        ctx2d.setLineDash([8, 6]);
        ctx2d.strokeRect(0, -rPrev.halfWidth, rPrev.range, rPrev.halfWidth * 2);
        ctx2d.setLineDash([]);
      } else {
        ctx2d.fillStyle = `rgba(74, 222, 128, ${(0.1 * alphaScale).toFixed(3)})`;
        ctx2d.fillRect(0, -rPrev.halfWidth, rPrev.longRangeThreshold, rPrev.halfWidth * 2);
        ctx2d.fillStyle = `rgba(242, 184, 75, ${(0.14 * alphaScale).toFixed(3)})`;
        ctx2d.fillRect(
          rPrev.longRangeThreshold,
          -rPrev.halfWidth,
          rPrev.range - rPrev.longRangeThreshold,
          rPrev.halfWidth * 2,
        );
        ctx2d.strokeStyle = `rgba(74, 222, 128, ${(0.85 * alphaScale).toFixed(3)})`;
        ctx2d.lineWidth = 2;
        ctx2d.strokeRect(0, -rPrev.halfWidth, rPrev.range, rPrev.halfWidth * 2);

        // 450px long-range +20% threshold divider
        ctx2d.strokeStyle = `rgba(242, 184, 75, ${(0.94 * alphaScale).toFixed(3)})`;
        ctx2d.lineWidth = 2.2;
        ctx2d.setLineDash([6, 4]);
        ctx2d.beginPath();
        ctx2d.moveTo(rPrev.longRangeThreshold, -rPrev.halfWidth);
        ctx2d.lineTo(rPrev.longRangeThreshold, rPrev.halfWidth);
        ctx2d.stroke();
        ctx2d.setLineDash([]);

        // Lv12 tailwind directional wind chevrons along the corridor
        if (rPrev.createsTailwind) {
          ctx2d.strokeStyle = `rgba(187, 247, 208, ${(0.58 * alphaScale).toFixed(3)})`;
          ctx2d.lineWidth = 1.8;
          for (let d = 120; d < rPrev.range - 40; d += 150) {
            ctx2d.beginPath();
            ctx2d.moveTo(d - 16, -rPrev.halfWidth * 0.45);
            ctx2d.lineTo(d + 10, 0);
            ctx2d.lineTo(d - 16, rPrev.halfWidth * 0.45);
            ctx2d.stroke();
          }
        }
      }
      ctx2d.restore();

      if (!rDisabled) {
        for (const tid of rPrev.hitTargetIds) {
          const enemy = unitMap.get(tid);
          if (!enemy) continue;
          const isBonus = bonusSet.has(tid);
          ctx2d.strokeStyle = isBonus
            ? `rgba(242, 184, 75, ${(0.96 * alphaScale).toFixed(3)})`
            : `rgba(134, 239, 172, ${(0.86 * alphaScale).toFixed(3)})`;
          ctx2d.lineWidth = isBonus ? 2.5 : 1.8;
          if (isBonus) {
            drawRegularPoly(enemy.pos.x, enemy.pos.y, enemy.radius + 8, 4, Math.PI / 4);
          } else {
            ctx2d.beginPath();
            ctx2d.arc(enemy.pos.x, enemy.pos.y, enemy.radius + 6, 0, Math.PI * 2);
          }
          ctx2d.stroke();
        }
      }
      break;
    }
  }
  ctx2d.restore();
}

/**
 * 铁壁核心视觉：一眼看懂的「嘲讽拉怪仇恨连线」与「玄甲护塔分盾光束」。
 */
function drawTauntAndShieldTethers(view: SimWorldView): void {
  const unitMap = new Map<EntityId, UnitState>();
  for (const u of view.units) {
    if (u.alive) unitMap.set(u.id, u);
  }

  const hero = getHeroUnit(view);
  // 1) 铁壁贴塔分盾能量连线（当铁壁与防御塔同时拥有护盾时高亮双盾联动）
  if (hero && hero.alive && hero.heroId === 'ironwall') {
    const iwSnap = heroSystem.getIronwallSnapshot(hero.id);
    if (iwSnap.towerShieldShareActive && iwSnap.lastSharedTowerId !== null) {
      const tower = unitMap.get(iwSnap.lastSharedTowerId);
      if (tower && tower.shield > 0) {
        ctx2d.save();
        ctx2d.strokeStyle = 'rgba(142, 242, 255, 0.85)';
        ctx2d.lineWidth = 3.2;
        ctx2d.setLineDash([10, 6]);
        ctx2d.lineDashOffset = -elapsedTime * 55;
        ctx2d.beginPath();
        ctx2d.moveTo(hero.pos.x, hero.pos.y);
        ctx2d.lineTo(tower.pos.x, tower.pos.y);
        ctx2d.stroke();
        ctx2d.setLineDash([]);
        ctx2d.fillStyle = COLOR_SHIELD_CYAN;
        ctx2d.font = '700 11px "Segoe UI", "Microsoft YaHei", sans-serif';
        ctx2d.textAlign = 'center';
        ctx2d.fillText(
          `护塔分盾 +${Math.round(tower.shield)}`,
          (hero.pos.x + tower.pos.x) * 0.5,
          (hero.pos.y + tower.pos.y) * 0.5 - 8,
        );
        ctx2d.restore();
      }
    }
  }

  // 2) 嘲讽仇恨连线：从每个被嘲讽敌军指向施法者，带行进箭头与头顶「嘲讽」徽标
  for (const enemy of view.units) {
    if (!enemy.alive || enemy.team !== 'enemy') continue;
    const taunt = enemy.statuses.find((s) => s.kind === 'taunt' && s.remainingTicks > 0);
    if (!taunt) continue;
    const taunter = unitMap.get(taunt.sourceId);
    if (!taunter) continue;

    const dx = taunter.pos.x - enemy.pos.x;
    const dy = taunter.pos.y - enemy.pos.y;
    const d = Math.hypot(dx, dy);
    if (d < 8) continue;
    const ang = Math.atan2(dy, dx);

    ctx2d.save();
    // Glowing golden-bronze aggro tether
    ctx2d.strokeStyle = 'rgba(242, 184, 75, 0.92)';
    ctx2d.lineWidth = 2.6;
    ctx2d.setLineDash([8, 5]);
    ctx2d.lineDashOffset = -elapsedTime * 70;
    ctx2d.beginPath();
    ctx2d.moveTo(enemy.pos.x, enemy.pos.y);
    ctx2d.lineTo(taunter.pos.x, taunter.pos.y);
    ctx2d.stroke();
    ctx2d.setLineDash([]);

    // Moving directional chevron along the tether pointing toward Ironwall
    const frac = (elapsedTime * 1.4) % 1;
    const cx = enemy.pos.x + dx * (0.25 + frac * 0.5);
    const cy = enemy.pos.y + dy * (0.25 + frac * 0.5);
    ctx2d.translate(cx, cy);
    ctx2d.rotate(ang);
    ctx2d.fillStyle = COLOR_WARM_IVORY;
    ctx2d.beginPath();
    ctx2d.moveTo(7, 0);
    ctx2d.lineTo(-5, -5);
    ctx2d.lineTo(-5, 5);
    ctx2d.closePath();
    ctx2d.fill();
    ctx2d.restore();
  }
}

function drawWorld(): void {
  const view = latestView;
  const hero = getHeroUnit(view);
  const wpSnap =
    hero && activeHeroId === 'windplume' ? heroSystem.getWindplumeSnapshot(hero.id) : undefined;

  ctx2d.fillStyle = COLOR_SKY;
  ctx2d.fillRect(0, 0, VIEW_W, VIEW_H);

  ctx2d.save();
  const shakeFade =
    activeHeroId === 'ironwall' ? Math.max(0, 1 - ironwallShakeAge / 0.28) : 0;
  const shakeX = shakeFade > 0.01 ? Math.sin(elapsedTime * 75) * 4.5 * shakeFade : 0;
  const shakeY = shakeFade > 0.01 ? Math.cos(elapsedTime * 62) * 3.5 * shakeFade : 0;
  ctx2d.translate(VIEW_W * 0.5 - camX + shakeX, VIEW_H * 0.5 - camY + shakeY);

  // 1. Starfield & Astrolabe background rings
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

  // 2. Vertical inlaid-brass stone causeway
  const laneX = 600;
  const halfW = 155;
  ctx2d.fillStyle = COLOR_CAUSEWAY_TRENCH;
  ctx2d.fillRect(laneX - halfW - 11, 60, (halfW + 11) * 2, 1710);
  ctx2d.fillStyle = COLOR_CAUSEWAY;
  ctx2d.fillRect(laneX - halfW, 68, halfW * 2, 1694);
  ctx2d.fillStyle = COLOR_CAUSEWAY_INNER;
  ctx2d.fillRect(laneX - (halfW - 26), 68, (halfW - 26) * 2, 1694);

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

    if (z.label === '天枢驰援阵' || z.label === '巡路策旗') {
      // Wayweaver W/R: Restrained celadon-jade astrolabe阵法 ring + rotating inner meridian ring
      const isUlt = z.label === '天枢驰援阵';
      ctx2d.globalAlpha = isUlt ? 0.14 : 0.11;
      ctx2d.fillStyle = '#a3e635';
      ctx2d.beginPath();
      ctx2d.arc(z.pos.x, z.pos.y, z.radius, 0, Math.PI * 2);
      ctx2d.fill();

      ctx2d.globalAlpha = 0.85;
      ctx2d.strokeStyle = isUlt ? '#f2b84b' : '#a3e635';
      ctx2d.lineWidth = isUlt ? 2.8 : 2.2;
      ctx2d.beginPath();
      ctx2d.arc(z.pos.x, z.pos.y, z.radius, 0, Math.PI * 2);
      ctx2d.stroke();

      ctx2d.globalAlpha = 0.5;
      ctx2d.strokeStyle = '#ecfccb';
      ctx2d.lineWidth = 1.5;
      ctx2d.setLineDash([10, 8]);
      ctx2d.beginPath();
      ctx2d.arc(
        z.pos.x,
        z.pos.y,
        z.radius * 0.72,
        elapsedTime * (isUlt ? 0.45 : -0.35),
        elapsedTime * (isUlt ? 0.45 : -0.35) + Math.PI * 2,
      );
      ctx2d.stroke();
      ctx2d.setLineDash([]);
      ctx2d.restore();
      continue;
    }

    if (z.label === '镇垣结界') {
      // Duskbell R: Restrained translucent bronze-jade circular sanctuary + inner bell ring
      ctx2d.globalAlpha = 0.12;
      ctx2d.fillStyle = '#2dd4bf';
      ctx2d.beginPath();
      ctx2d.arc(z.pos.x, z.pos.y, z.radius, 0, Math.PI * 2);
      ctx2d.fill();

      ctx2d.globalAlpha = 0.85;
      ctx2d.strokeStyle = '#2dd4bf';
      ctx2d.lineWidth = 2.6;
      ctx2d.beginPath();
      ctx2d.arc(z.pos.x, z.pos.y, z.radius, 0, Math.PI * 2);
      ctx2d.stroke();

      ctx2d.globalAlpha = 0.45;
      ctx2d.strokeStyle = '#99f6e4';
      ctx2d.lineWidth = 1.5;
      ctx2d.setLineDash([12, 8]);
      ctx2d.beginPath();
      ctx2d.arc(z.pos.x, z.pos.y, z.radius * 0.78, elapsedTime * 0.35, elapsedTime * 0.35 + Math.PI * 2);
      ctx2d.stroke();
      ctx2d.setLineDash([]);
      ctx2d.restore();
      continue;
    }

    if (z.label === '千钧封岳') {
      // Beat 1/2 Ironwall R: Monumental octagonal bronze monolith bastion + 8 stone corner pillars
      const progress = 1 - ratio;
      const iwSnapForZone =
        hero && activeHeroId === 'ironwall' ? heroSystem.getIronwallSnapshot(hero.id) : null;
      const urgent = Boolean(iwSnapForZone?.sealRingDetonatesOnExpire) && z.remainingTicks <= 51; // last 0.85s Lv12 molten charge-up only!
      const pulse = 0.5 + 0.5 * Math.sin(elapsedTime * (urgent ? 18 : 7));
      ctx2d.globalAlpha = 0.14 + (urgent ? pulse * 0.09 : 0.03);
      ctx2d.fillStyle = urgent ? '#ffcf6b' : '#c89b54';
      drawRegularPoly(z.pos.x, z.pos.y, z.radius, 8, Math.PI / 8);
      ctx2d.fill();

      ctx2d.globalAlpha = 0.92;
      ctx2d.strokeStyle = urgent ? '#fff3b0' : '#f3d08a';
      ctx2d.lineWidth = urgent ? 4.8 : 3.6;
      drawRegularPoly(z.pos.x, z.pos.y, z.radius, 8, Math.PI / 8);
      ctx2d.stroke();

      ctx2d.globalAlpha = 0.52;
      ctx2d.strokeStyle = '#c89b54';
      ctx2d.lineWidth = 2;
      drawRegularPoly(z.pos.x, z.pos.y, z.radius * 0.82, 8, Math.PI / 8 + progress * 0.25);
      ctx2d.stroke();

      // 8 heavy corner monolith stones around the perimeter
      ctx2d.globalAlpha = 0.94;
      for (let k = 0; k < 8; k += 1) {
        const a = Math.PI / 8 + (k * Math.PI) / 4;
        const px = z.pos.x + Math.cos(a) * z.radius;
        const py = z.pos.y + Math.sin(a) * z.radius;
        ctx2d.fillStyle = urgent ? '#fff3b0' : '#d8a24a';
        ctx2d.strokeStyle = '#3b2810';
        ctx2d.lineWidth = 2;
        drawRegularPoly(px, py, urgent ? 11 : 9, 4, a);
        ctx2d.fill();
        ctx2d.stroke();
      }
      ctx2d.restore();
      continue;
    }

    if (z.label === '千钧震波') {
      // Beat 2 Ironwall R: Expanding concentric seismic shockwave pulse every 0.50s
      const expand = 0.22 + 0.78 * (1 - ratio);
      const curR = z.radius * expand;
      ctx2d.globalAlpha = Math.max(0.18, ratio * 0.85);
      ctx2d.strokeStyle = '#f3d08a';
      ctx2d.lineWidth = 4.2 * ratio + 1.2;
      ctx2d.beginPath();
      ctx2d.arc(z.pos.x, z.pos.y, curR, 0, Math.PI * 2);
      ctx2d.stroke();

      ctx2d.globalAlpha = Math.max(0.1, ratio * 0.45);
      ctx2d.strokeStyle = '#fff3d1';
      ctx2d.lineWidth = 1.8;
      ctx2d.beginPath();
      ctx2d.arc(z.pos.x, z.pos.y, curR * 0.86, 0, Math.PI * 2);
      ctx2d.stroke();
      ctx2d.restore();
      continue;
    }

    if (z.label === '千钧引爆') {
      // Beat 3 Ironwall Lv12 R: Explosive molten gold-bronze rupture sunburst + 8 radial tectonic cracks
      const burst = 1 - ratio;
      const outerR = z.radius * (0.72 + 0.34 * burst);
      const grad = ctx2d.createRadialGradient(
        z.pos.x,
        z.pos.y,
        z.radius * 0.15,
        z.pos.x,
        z.pos.y,
        outerR,
      );
      grad.addColorStop(0, `rgba(255, 243, 176, ${(0.34 * ratio).toFixed(3)})`);
      grad.addColorStop(0.65, `rgba(242, 184, 75, ${(0.28 * ratio).toFixed(3)})`);
      grad.addColorStop(1, 'rgba(200, 155, 84, 0)');
      ctx2d.fillStyle = grad;
      ctx2d.beginPath();
      ctx2d.arc(z.pos.x, z.pos.y, outerR, 0, Math.PI * 2);
      ctx2d.fill();

      ctx2d.globalAlpha = Math.max(0.25, ratio * 0.98);
      ctx2d.strokeStyle = '#fff3b0';
      ctx2d.lineWidth = 5.5 * ratio + 1.5;
      drawRegularPoly(z.pos.x, z.pos.y, outerR, 8, Math.PI / 8);
      ctx2d.stroke();

      ctx2d.strokeStyle = '#f3d08a';
      ctx2d.lineWidth = 2.6 * ratio + 0.8;
      for (let k = 0; k < 8; k += 1) {
        const a = Math.PI / 8 + (k * Math.PI) / 4;
        ctx2d.beginPath();
        ctx2d.moveTo(z.pos.x + Math.cos(a) * 42, z.pos.y + Math.sin(a) * 42);
        ctx2d.lineTo(z.pos.x + Math.cos(a) * outerR, z.pos.y + Math.sin(a) * outerR);
        ctx2d.stroke();
      }
      ctx2d.restore();
      continue;
    }

    if (z.label === '裂垣返冷' || z.label === '磐岩承压') {
      const expand = 0.35 + 0.65 * (1 - ratio);
      const curR = z.radius * expand;
      ctx2d.globalAlpha = Math.max(0.14, ratio * 0.28);
      ctx2d.fillStyle = hex;
      ctx2d.beginPath();
      ctx2d.arc(z.pos.x, z.pos.y, curR, 0, Math.PI * 2);
      ctx2d.fill();
      ctx2d.globalAlpha = Math.max(0.3, ratio * 0.94);
      ctx2d.strokeStyle = z.label === '裂垣返冷' ? '#fff3b0' : '#f3d08a';
      ctx2d.lineWidth = 3.8 * ratio + 1.2;
      drawRegularPoly(z.pos.x, z.pos.y, curR, 6, elapsedTime * 1.2);
      ctx2d.stroke();
      ctx2d.restore();
      continue;
    }

    if (z.label === '贯风穿刺') {
      // Restrained razor-clean emerald piercing double-chevron streak ONLY on actual 4th-shot fire (no muddy bloom!)
      const wpOwner = view.units.find((u) => u.id === z.sourceId);
      const streakAng = wpOwner ? wpOwner.facing : -Math.PI / 2;
      const halfLen = 58 + (1 - ratio) * 28;
      ctx2d.translate(z.pos.x, z.pos.y);
      ctx2d.rotate(streakAng);
      ctx2d.globalAlpha = Math.max(0.18, ratio * 0.92);
      ctx2d.strokeStyle = '#6ee7b7';
      ctx2d.lineWidth = 2.6 * ratio + 0.8;
      ctx2d.beginPath();
      ctx2d.moveTo(-halfLen, 0);
      ctx2d.lineTo(halfLen, 0);
      ctx2d.stroke();

      ctx2d.strokeStyle = '#fff3d1';
      ctx2d.lineWidth = 1.4 * ratio + 0.4;
      ctx2d.beginPath();
      ctx2d.moveTo(-halfLen * 0.6, 0);
      ctx2d.lineTo(halfLen * 0.9, 0);
      ctx2d.stroke();

      // Two crisp minimal directional wind chevrons
      ctx2d.strokeStyle = '#a7f3d0';
      ctx2d.lineWidth = 1.8 * ratio + 0.6;
      for (const cx of [-12, 22]) {
        ctx2d.beginPath();
        ctx2d.moveTo(cx - 8, -7);
        ctx2d.lineTo(cx + 4, 0);
        ctx2d.lineTo(cx - 8, 7);
        ctx2d.stroke();
      }
      ctx2d.restore();
      continue;
    }

    if (z.label === '长风远狙') {
      // Crisp emerald-gold sniper reticle burst on flying / >=450px +20% bonus hit
      const expand = 0.45 + 0.65 * (1 - ratio);
      const curR = z.radius * expand;
      ctx2d.globalAlpha = Math.max(0.24, ratio * 0.95);
      ctx2d.strokeStyle = '#fef08a';
      ctx2d.lineWidth = 2.8 * ratio + 1;
      ctx2d.beginPath();
      ctx2d.arc(z.pos.x, z.pos.y, curR, 0, Math.PI * 2);
      ctx2d.stroke();

      ctx2d.strokeStyle = '#86efac';
      ctx2d.lineWidth = 2 * ratio + 0.8;
      drawFourPointStar(z.pos.x, z.pos.y, curR * 0.85, curR * 0.25, Math.PI / 4);
      ctx2d.stroke();
      ctx2d.restore();
      continue;
    }

    if (z.label === '顺风加速带') {
      // Airy non-obstructive Lv12 tailwind boost marker (light outline + drifting chevron, never obscures combat!)
      ctx2d.globalAlpha = Math.max(0.05, ratio * 0.1);
      ctx2d.fillStyle = '#86efac';
      ctx2d.beginPath();
      ctx2d.arc(z.pos.x, z.pos.y, z.radius * 0.82, 0, Math.PI * 2);
      ctx2d.fill();

      ctx2d.globalAlpha = Math.max(0.24, ratio * 0.62);
      ctx2d.strokeStyle = '#86efac';
      ctx2d.lineWidth = 1.8;
      ctx2d.setLineDash([9, 8]);
      ctx2d.beginPath();
      ctx2d.arc(z.pos.x, z.pos.y, z.radius * 0.82, elapsedTime * 1.1, elapsedTime * 1.1 + Math.PI * 2);
      ctx2d.stroke();
      ctx2d.setLineDash([]);
      ctx2d.restore();
      continue;
    }

    if (z.label === '陨星预警' || z.label === '小星陨预警') {
      // Shrinking celestial astrolabe countdown ring converging to center before impact
      const isPrimary = z.label === '陨星预警';
      const innerR = Math.max(8, z.radius * ratio);
      ctx2d.globalAlpha = 0.12 + (1 - ratio) * 0.14;
      ctx2d.fillStyle = isPrimary ? '#f5c443' : '#fef08a';
      ctx2d.beginPath();
      ctx2d.arc(z.pos.x, z.pos.y, z.radius, 0, Math.PI * 2);
      ctx2d.fill();

      ctx2d.globalAlpha = 0.92;
      ctx2d.strokeStyle = isPrimary ? '#fff3b0' : '#fef08a';
      ctx2d.lineWidth = isPrimary ? 3.2 : 2.2;
      ctx2d.setLineDash([10, 6]);
      ctx2d.beginPath();
      ctx2d.arc(z.pos.x, z.pos.y, z.radius, elapsedTime * 1.4, elapsedTime * 1.4 + Math.PI * 2);
      ctx2d.stroke();
      ctx2d.setLineDash([]);

      // Converging inner countdown ring + rotating 4-point star
      ctx2d.strokeStyle = '#fef08a';
      ctx2d.lineWidth = isPrimary ? 2.6 : 1.8;
      ctx2d.beginPath();
      ctx2d.arc(z.pos.x, z.pos.y, innerR, 0, Math.PI * 2);
      ctx2d.stroke();
      drawFourPointStar(z.pos.x, z.pos.y, isPrimary ? 26 : 15, isPrimary ? 10 : 6, -elapsedTime * 2.4);
      ctx2d.stroke();
      ctx2d.restore();
      continue;
    }

    if (z.label === '陨星焦坑' || z.label === '余烬星链') {
      const isChain = z.label === '余烬星链';
      const curR = isChain ? z.radius * (0.45 + 0.65 * (1 - ratio)) : z.radius;
      const grad = ctx2d.createRadialGradient(z.pos.x, z.pos.y, curR * 0.1, z.pos.x, z.pos.y, curR);
      grad.addColorStop(0, `rgba(255, 243, 176, ${(0.3 * ratio).toFixed(3)})`);
      grad.addColorStop(0.65, `rgba(245, 196, 67, ${(0.2 * ratio).toFixed(3)})`);
      grad.addColorStop(1, 'rgba(245, 196, 67, 0)');
      ctx2d.fillStyle = grad;
      ctx2d.beginPath();
      ctx2d.arc(z.pos.x, z.pos.y, curR, 0, Math.PI * 2);
      ctx2d.fill();

      ctx2d.globalAlpha = Math.max(0.28, ratio * 0.94);
      ctx2d.strokeStyle = isChain ? '#fff3b0' : '#f5c443';
      ctx2d.lineWidth = isChain ? 3.4 * ratio + 1 : 2.8;
      ctx2d.beginPath();
      ctx2d.arc(z.pos.x, z.pos.y, curR, 0, Math.PI * 2);
      ctx2d.stroke();
      if (isChain) {
        drawFourPointStar(z.pos.x, z.pos.y, curR * 0.78, curR * 0.24, Math.PI / 4);
        ctx2d.stroke();
      }
      ctx2d.restore();
      continue;
    }

    if (z.label === '破浪斩杀' || z.label === '饮潮反震' || z.label === '断潮破盾') {
      const expand = 0.35 + 0.7 * (1 - ratio);
      const curR = z.radius * expand;
      ctx2d.globalAlpha = Math.max(0.16, ratio * 0.28);
      ctx2d.fillStyle =
        z.label === '断潮破盾'
          ? COLOR_SHIELD_CYAN
          : z.label === '破浪斩杀'
            ? '#fef08a'
            : '#ffba7a';
      ctx2d.beginPath();
      ctx2d.arc(z.pos.x, z.pos.y, curR, 0, Math.PI * 2);
      ctx2d.fill();

      ctx2d.globalAlpha = Math.max(0.3, ratio * 0.95);
      ctx2d.strokeStyle =
        z.label === '断潮破盾'
          ? COLOR_SHIELD_CYAN
          : z.label === '破浪斩杀'
            ? '#fff3b0'
            : '#ffba7a';
      ctx2d.lineWidth = 3.8 * ratio + 1.2;
      if (z.label === '断潮破盾') {
        drawRegularPoly(z.pos.x, z.pos.y, curR, 6, elapsedTime * 1.6);
      } else {
        ctx2d.beginPath();
        ctx2d.arc(z.pos.x, z.pos.y, curR, 0, Math.PI * 2);
      }
      ctx2d.stroke();
      ctx2d.restore();
      continue;
    }

    ctx2d.globalAlpha = Math.max(0.08, ratio * 0.16);
    ctx2d.fillStyle = hex;
    ctx2d.beginPath();
    ctx2d.arc(z.pos.x, z.pos.y, z.radius, 0, Math.PI * 2);
    ctx2d.fill();

    ctx2d.globalAlpha = Math.max(0.32, ratio * 0.88);
    ctx2d.strokeStyle = hex;
    ctx2d.lineWidth = 2.6;
    ctx2d.setLineDash([12, 7]);
    ctx2d.beginPath();
    ctx2d.arc(z.pos.x, z.pos.y, z.radius, elapsedTime * 1.4, elapsedTime * 1.4 + Math.PI * 2);
    ctx2d.stroke();

    ctx2d.globalAlpha = Math.max(0.24, ratio * 0.6);
    ctx2d.strokeStyle = COLOR_WARM_IVORY;
    ctx2d.lineWidth = 1.2;
    ctx2d.setLineDash([]);
    ctx2d.beginPath();
    ctx2d.arc(z.pos.x, z.pos.y, z.radius * 0.68, -elapsedTime * 2, -elapsedTime * 2 + Math.PI * 1.25);
    ctx2d.stroke();
    ctx2d.restore();
  }

  // 4. Skill aiming telegraph + cast shape flash + Taunt/Shield tethers
  if (hero && hero.alive) {
    const wBoosted = (wpSnap?.wRangeBuffRemainingSeconds ?? 0) > 0;
    ctx2d.save();
    ctx2d.strokeStyle = wBoosted
      ? 'rgba(74, 222, 128, 0.52)'
      : 'rgba(216, 162, 74, 0.22)';
    ctx2d.lineWidth = wBoosted ? 2.2 : 1.2;
    ctx2d.setLineDash([7, 7]);
    ctx2d.beginPath();
    ctx2d.arc(hero.pos.x, hero.pos.y, hero.attackRange, 0, Math.PI * 2);
    ctx2d.stroke();
    ctx2d.restore();

    const aimDir = resolveAimDir(hero, screenToWorld(mouseScreen));
    if (hoveredSkill) {
      drawSkillShapePreview(hero, activeHeroId, hoveredSkill, aimDir, 1.0);
    } else if ((wpSnap?.eBuffRemainingSeconds ?? 0) > 0) {
      drawSkillShapePreview(hero, 'windplume', 'E', aimDir, 0.42);
    }
  }

  for (const fx of castVfxList) {
    const fade = 1 - fx.age / fx.duration;
    // 历史施法淡出残影代表已成功生效的技能，剥离施法后新增的控制/阵亡状态以防瞬间闪红
    const ghostHero = hero
      ? { ...hero, pos: fx.origin, alive: true, hp: Math.max(1, hero.hp), statuses: [] }
      : undefined;
    if (ghostHero) {
      drawSkillShapePreview(ghostHero, fx.heroId, fx.slot, fx.aimDir, fade, fx.isQ2, fx.targetPos);
      if (fx.slot === 'R' && (fx.heroId === 'windplume' || fx.heroId === 'tidebreaker')) {
        const ultRange =
          fx.heroId === 'tidebreaker'
            ? TIDEBREAKER_R_RANGE
            : getHeroDefinition('windplume').skills.R.range;
        const ang = Math.atan2(fx.aimDir.y, fx.aimDir.x);
        ctx2d.save();
        ctx2d.translate(fx.origin.x, fx.origin.y);
        ctx2d.rotate(ang);
        ctx2d.strokeStyle =
          fx.heroId === 'tidebreaker'
            ? `rgba(230, 126, 34, ${(fade * 0.85).toFixed(3)})`
            : `rgba(74, 222, 128, ${(fade * 0.85).toFixed(3)})`;
        ctx2d.lineWidth = (fx.heroId === 'tidebreaker' ? 62 : 22) * fade;
        ctx2d.beginPath();
        ctx2d.moveTo(0, 0);
        ctx2d.lineTo(ultRange, 0);
        ctx2d.stroke();
        ctx2d.strokeStyle = `rgba(255, 243, 209, ${(fade * 0.95).toFixed(3)})`;
        ctx2d.lineWidth = (fx.heroId === 'tidebreaker' ? 10 : 6) * fade;
        ctx2d.beginPath();
        ctx2d.moveTo(0, 0);
        ctx2d.lineTo(ultRange, 0);
        ctx2d.stroke();
        ctx2d.restore();
      }
    }
  }

  drawTauntAndShieldTethers(view);

  // 5. Units
  for (const u of view.units) {
    if (!u.alive) continue;
    drawUnit(u);
  }

  // 5b. Hero-specific top-layer predictability overlays (drawn above units so text is never occluded)
  if (hero) {
    if (activeHeroId === 'nightswallow') {
      drawNightswallowExecuteOverlay(view, hero);
    } else if (activeHeroId === 'starspark') {
      drawStarsparkPredictabilityOverlay(view, hero);
    } else if (activeHeroId === 'tidebreaker') {
      drawTidebreakerPredictabilityOverlay(view, hero);
    } else if (activeHeroId === 'lanternkeeper') {
      drawLanternkeeperPredictabilityOverlay(view, hero);
    } else if (activeHeroId === 'ironwall') {
      drawIronwallPredictabilityOverlay(view, hero);
    } else if (activeHeroId === 'duskbell') {
      drawDuskbellPredictabilityOverlay(view, hero);
    } else if (activeHeroId === 'wayweaver') {
      drawWayweaverPredictabilityOverlay(view, hero);
    } else if (activeHeroId === 'windplume') {
      drawWindplumePredictabilityOverlay(view, hero);
    }
  }

  // 6. Projectiles
  for (const p of view.projectiles) {
    drawProjectile(p);
  }

  // 7. Merged floating damage/heal/gold numbers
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

  const aimWorld = screenToWorld(mouseScreen);
  ctx2d.strokeStyle = 'rgba(242, 184, 75, 0.78)';
  ctx2d.lineWidth = 1.6;
  ctx2d.beginPath();
  ctx2d.arc(aimWorld.x, aimWorld.y, 9, 0, Math.PI * 2);
  ctx2d.stroke();

  ctx2d.restore();

  // 8. Screen-space warm-golden sanctuary edge glow during Lanternkeeper R invulnerability & Cast/Save/Bloom beats
  if (activeHeroId === 'lanternkeeper') {
    const lkSnap = hero ? heroSystem.getLanternkeeperSnapshot(hero.id, view.tick) : null;
    const isActiveR = (lkSnap?.eternalInvulnActiveCount ?? 0) > 0;
    const flashFade = Math.max(0, 1 - lanternSanctuaryFlashAge / 0.65);
    if (isActiveR || flashFade > 0.01) {
      const pulse = 0.5 + 0.5 * Math.sin(elapsedTime * 6);
      const edgeAlpha = Math.min(
        0.42,
        (isActiveR ? 0.16 + pulse * 0.06 : 0) + flashFade * 0.24,
      );
      ctx2d.save();
      const grad = ctx2d.createRadialGradient(
        VIEW_W * 0.5,
        VIEW_H * 0.5,
        VIEW_H * 0.34,
        VIEW_W * 0.5,
        VIEW_H * 0.5,
        VIEW_W * 0.62,
      );
      const edgeRgb =
        lanternFlashTone === 'bloom' && flashFade > 0.05
          ? '134, 239, 172'
          : '255, 243, 176';
      grad.addColorStop(0, `rgba(${edgeRgb}, 0)`);
      grad.addColorStop(1, `rgba(${edgeRgb}, ${edgeAlpha.toFixed(3)})`);
      ctx2d.fillStyle = grad;
      ctx2d.fillRect(0, 0, VIEW_W, VIEW_H);
      ctx2d.restore();
    }
  } else if (activeHeroId === 'ironwall') {
    const iwSnap = hero ? heroSystem.getIronwallSnapshot(hero.id) : null;
    const isActiveSeal = (iwSnap?.activeSealRings ?? 0) > 0;
    const flashDur = ironwallFlashTone === 'tremor' ? 0.24 : 0.55;
    const flashFade = Math.max(0, 1 - ironwallFlashAge / flashDur);
    if (isActiveSeal || flashFade > 0.01) {
      const edgeAlpha = Math.min(
        0.38,
        (isActiveSeal ? 0.1 : 0) +
          flashFade * (ironwallFlashTone === 'detonate' ? 0.28 : ironwallFlashTone === 'tremor' ? 0.1 : 0.2),
      );
      ctx2d.save();
      const grad = ctx2d.createRadialGradient(
        VIEW_W * 0.5,
        VIEW_H * 0.5,
        VIEW_H * 0.36,
        VIEW_W * 0.5,
        VIEW_H * 0.5,
        VIEW_W * 0.62,
      );
      const edgeRgb =
        ironwallFlashTone === 'detonate' && flashFade > 0.05
          ? '255, 224, 130'
          : '200, 155, 84';
      grad.addColorStop(0, `rgba(${edgeRgb}, 0)`);
      grad.addColorStop(1, `rgba(${edgeRgb}, ${edgeAlpha.toFixed(3)})`);
      ctx2d.fillStyle = grad;
      ctx2d.fillRect(0, 0, VIEW_W, VIEW_H);
      ctx2d.restore();
    }
  }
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

    // Shielded watchtower hexagonal barrier (Ironwall W 40% tower shield share)
    if (u.shield > 0) {
      ctx2d.strokeStyle = COLOR_SHIELD_CYAN;
      ctx2d.lineWidth = 3.2;
      drawRegularPoly(0, 0, r + 9, 6, elapsedTime * 0.8);
      ctx2d.stroke();
    }
  } else if (u.kind === 'hero') {
    const accent = `#${u.accentColor.toString(16).padStart(6, '0')}`;
    ctx2d.fillStyle = `${accent}28`;
    ctx2d.beginPath();
    ctx2d.arc(0, 0, r + 11, 0, Math.PI * 2);
    ctx2d.fill();
    ctx2d.strokeStyle = accent;
    ctx2d.lineWidth = 2.2;
    ctx2d.beginPath();
    ctx2d.arc(0, 0, r + 8, 0, Math.PI * 2);
    ctx2d.stroke();

    ctx2d.strokeStyle = 'rgba(255, 243, 209, 0.72)';
    ctx2d.lineWidth = 1.4;
    ctx2d.setLineDash([5, 5]);
    ctx2d.beginPath();
    ctx2d.arc(0, 0, r + 13, elapsedTime * 0.6, elapsedTime * 0.6 + Math.PI * 2);
    ctx2d.stroke();
    ctx2d.setLineDash([]);

    if (u.shield > 0) {
      ctx2d.strokeStyle = COLOR_SHIELD_CYAN;
      ctx2d.lineWidth = 3;
      drawRegularPoly(0, 0, r + 6, 6, -elapsedTime * 0.9);
      ctx2d.stroke();
    }
    if (u.statuses.some((s) => s.kind === 'invulnerable' && s.remainingTicks > 0)) {
      const invPulse = 1 + Math.sin(elapsedTime * 8) * 0.06;
      // Luminous warm-golden sanctuary beam + rotating 8-point lantern dome around invulnerable hero
      const beamGrad = ctx2d.createLinearGradient(0, -r - 70, 0, r + 14);
      beamGrad.addColorStop(0, 'rgba(255, 243, 176, 0)');
      beamGrad.addColorStop(0.55, 'rgba(255, 243, 176, 0.24)');
      beamGrad.addColorStop(1, 'rgba(253, 186, 116, 0.36)');
      ctx2d.fillStyle = beamGrad;
      ctx2d.fillRect(-r * 0.9, -r - 70, r * 1.8, r * 2 + 84);

      ctx2d.fillStyle = 'rgba(255, 243, 176, 0.22)';
      ctx2d.beginPath();
      ctx2d.arc(0, 0, (r + 16) * invPulse, 0, Math.PI * 2);
      ctx2d.fill();

      ctx2d.strokeStyle = '#fff3b0';
      ctx2d.lineWidth = 3.2;
      ctx2d.beginPath();
      ctx2d.arc(0, 0, (r + 16) * invPulse, 0, Math.PI * 2);
      ctx2d.stroke();

      ctx2d.strokeStyle = 'rgba(253, 186, 116, 0.92)';
      ctx2d.lineWidth = 1.8;
      drawRegularPoly(0, 0, (r + 22) * invPulse, 8, elapsedTime * 1.6);
      ctx2d.stroke();
    }

    ctx2d.rotate(u.facing);
    ctx2d.fillStyle = COLOR_WARM_IVORY;
    ctx2d.beginPath();
    ctx2d.moveTo(r + 22, 0);
    ctx2d.lineTo(r + 14, -6);
    ctx2d.lineTo(r + 14, 6);
    ctx2d.closePath();
    ctx2d.fill();

    ctx2d.fillStyle = '#162040';
    ctx2d.beginPath();
    ctx2d.arc(0, 0, r * 0.82, 0, Math.PI * 2);
    ctx2d.fill();

    if (u.heroId === 'duskbell') {
      // Duskbell bronze-jade bell silhouette (kept upright regardless of facing rotation!)
      ctx2d.save();
      ctx2d.rotate(-u.facing);
      ctx2d.fillStyle = 'rgba(45, 212, 191, 0.34)';
      ctx2d.strokeStyle = accent;
      ctx2d.lineWidth = 2.6;
      ctx2d.beginPath();
      ctx2d.moveTo(-r * 0.52, -r * 0.68);
      ctx2d.quadraticCurveTo(0, -r * 1.0, r * 0.52, -r * 0.68);
      ctx2d.lineTo(r * 0.88, r * 0.6);
      ctx2d.lineTo(-r * 0.88, r * 0.6);
      ctx2d.closePath();
      ctx2d.fill();
      ctx2d.stroke();
      ctx2d.fillStyle = COLOR_WARM_IVORY;
      ctx2d.beginPath();
      ctx2d.arc(0, r * 0.78, r * 0.22, 0, Math.PI * 2);
      ctx2d.fill();
      ctx2d.restore();
    } else if (u.silhouette === 'compass' || u.heroId === 'wayweaver') {
      // Wayweaver celestial astrolabe compass silhouette (upright ring + cardinal brass ticks + ivory needle)
      ctx2d.save();
      ctx2d.rotate(-u.facing);
      ctx2d.fillStyle = 'rgba(163, 230, 53, 0.28)';
      ctx2d.strokeStyle = accent;
      ctx2d.lineWidth = 2.6;
      ctx2d.beginPath();
      ctx2d.arc(0, 0, r * 0.94, 0, Math.PI * 2);
      ctx2d.fill();
      ctx2d.stroke();
      ctx2d.strokeStyle = COLOR_AMBER_GOLD;
      ctx2d.lineWidth = 2;
      for (let k = 0; k < 4; k += 1) {
        const a = (k * Math.PI) / 2;
        ctx2d.beginPath();
        ctx2d.moveTo(Math.cos(a) * r * 0.62, Math.sin(a) * r * 0.62);
        ctx2d.lineTo(Math.cos(a) * r * 1.12, Math.sin(a) * r * 1.12);
        ctx2d.stroke();
      }
      ctx2d.fillStyle = COLOR_WARM_IVORY;
      ctx2d.beginPath();
      ctx2d.moveTo(0, -r * 0.72);
      ctx2d.lineTo(r * 0.24, 0);
      ctx2d.lineTo(0, r * 0.72);
      ctx2d.lineTo(-r * 0.24, 0);
      ctx2d.closePath();
      ctx2d.fill();
      ctx2d.restore();
    } else if (u.silhouette === 'shield') {
      // Ironwall heavy hexagonal bronze tower-shield silhouette
      ctx2d.fillStyle = 'rgba(200, 155, 84, 0.32)';
      ctx2d.strokeStyle = accent;
      ctx2d.lineWidth = 3;
      drawRegularPoly(0, 0, r * 0.95, 6, 0);
      ctx2d.fill();
      ctx2d.stroke();
      ctx2d.strokeStyle = COLOR_WARM_IVORY;
      ctx2d.lineWidth = 4;
      ctx2d.beginPath();
      ctx2d.arc(0, 0, r * 1.05, -0.95, 0.95);
      ctx2d.stroke();
    } else if (u.silhouette === 'blade') {
      // Tidebreaker sweeping heavy odachi / wave-cleaver blade silhouette
      ctx2d.strokeStyle = accent;
      ctx2d.lineWidth = 3.4;
      ctx2d.beginPath();
      ctx2d.moveTo(-r * 0.85, -r * 0.55);
      ctx2d.quadraticCurveTo(r * 0.4, -r * 0.95, r * 1.38, 0);
      ctx2d.stroke();
      ctx2d.strokeStyle = COLOR_WARM_IVORY;
      ctx2d.lineWidth = 2.4;
      ctx2d.beginPath();
      ctx2d.moveTo(-r * 0.7, r * 0.25);
      ctx2d.lineTo(r * 1.35, 0);
      ctx2d.stroke();
    } else if (u.silhouette === 'wing') {
      // Nightswallow twin swept swallow-blade wings silhouette
      ctx2d.fillStyle = 'rgba(56, 189, 248, 0.28)';
      ctx2d.strokeStyle = accent;
      ctx2d.lineWidth = 2.6;
      ctx2d.beginPath();
      ctx2d.moveTo(r * 1.35, 0);
      ctx2d.lineTo(-r * 0.5, -r * 1.05);
      ctx2d.lineTo(-r * 0.1, 0);
      ctx2d.lineTo(-r * 0.5, r * 1.05);
      ctx2d.closePath();
      ctx2d.fill();
      ctx2d.stroke();
    } else if (u.silhouette === 'star') {
      // Starspark astrolabe 4-point star mage silhouette
      ctx2d.fillStyle = 'rgba(245, 196, 67, 0.34)';
      ctx2d.strokeStyle = accent;
      ctx2d.lineWidth = 2.4;
      drawFourPointStar(0, 0, r * 1.15, r * 0.46, 0);
      ctx2d.fill();
      ctx2d.stroke();
    } else if (u.silhouette === 'lantern') {
      // Lanternkeeper octagonal warm lantern silhouette
      ctx2d.fillStyle = 'rgba(255, 243, 176, 0.34)';
      ctx2d.strokeStyle = accent;
      ctx2d.lineWidth = 2.4;
      drawRegularPoly(0, 0, r * 0.96, 8, Math.PI / 8);
      ctx2d.fill();
      ctx2d.stroke();
    } else {
      // Windplume recurve bow silhouette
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
    }
    ctx2d.fillStyle = COLOR_WARM_IVORY;
    drawFourPointStar(0, 0, r * 0.34, r * 0.14, 0);
    ctx2d.fill();
  } else {
    const isAlly = u.team === 'ally';
    const isSlowed = u.statuses.some((s) => s.kind === 'slow');
    const isTaunted = u.statuses.some((s) => s.kind === 'taunt' && s.remainingTicks > 0);
    const isRooted = u.statuses.some((s) => s.kind === 'root' && s.remainingTicks > 0);

    // Status ground indicators BEFORE rotation
    if (isTaunted) {
      ctx2d.strokeStyle = COLOR_AMBER_GOLD;
      ctx2d.lineWidth = 2.4;
      ctx2d.beginPath();
      ctx2d.arc(0, 0, r + 6, 0, Math.PI * 2);
      ctx2d.stroke();
    }
    if (isRooted) {
      ctx2d.strokeStyle = '#f3d08a';
      ctx2d.lineWidth = 2.4;
      drawRegularPoly(0, 0, r + 8, 4, Math.PI / 4);
      ctx2d.stroke();
    }

    ctx2d.rotate(u.facing);
    if (u.minionArchetype === 'ranged') {
      ctx2d.fillStyle = isAlly ? '#f0c975' : '#8e247c';
      ctx2d.strokeStyle = isTaunted
        ? COLOR_AMBER_GOLD
        : isSlowed
          ? '#7dd3fc'
          : isAlly
            ? COLOR_WARM_IVORY
            : '#e873ff';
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
      ctx2d.fillStyle = '#6e1f94';
      ctx2d.strokeStyle = '#ffb35c';
      ctx2d.lineWidth = 1.8;
      drawFourPointStar(0, 0, r * 1.25, r * 0.55, elapsedTime * 2);
      ctx2d.fill();
      ctx2d.stroke();
    } else {
      ctx2d.fillStyle = isAlly ? '#28b5a2' : '#4b1d82';
      ctx2d.strokeStyle = isTaunted
        ? COLOR_AMBER_GOLD
        : isSlowed
          ? '#7dd3fc'
          : isAlly
            ? '#f2c86b'
            : '#a864ff';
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

  // Overhead HP + Shield bar
  const barW =
    u.kind === 'beacon'
      ? 92
      : u.kind === 'tower' || u.kind === 'boss'
        ? 76
        : u.kind === 'beast'
          ? 68
          : u.kind === 'hero'
            ? 58
            : 28;
  const barH =
    u.kind === 'hero' ||
    u.kind === 'tower' ||
    u.kind === 'beacon' ||
    u.kind === 'boss' ||
    u.kind === 'beast'
      ? 6
      : 4;
  const bx = x - barW * 0.5;
  const by =
    y -
    r -
    (u.kind === 'hero'
      ? 22
      : u.kind === 'tower' || u.kind === 'boss' || u.kind === 'beast'
        ? 18
        : 12);
  ctx2d.fillStyle = 'rgba(9, 13, 31, 0.92)';
  ctx2d.fillRect(bx - 1, by - 1, barW + 2, barH + 2);
  const hpRatio = Math.max(0, Math.min(1, u.hp / Math.max(1, u.maxHp)));
  ctx2d.fillStyle =
    u.kind === 'beacon'
      ? COLOR_AMBER_GOLD
      : u.team === 'ally'
        ? '#3de09a'
        : '#b85cff';
  ctx2d.fillRect(bx, by, barW * hpRatio, barH);
  if (u.shield > 0) {
    const shieldW = Math.min(barW, barW * (u.shield / Math.max(1, u.maxHp)));
    ctx2d.fillStyle = COLOR_SHIELD_CYAN;
    ctx2d.fillRect(bx + barW - shieldW, by, shieldW, barH);
  }

  // Crisp overhead status tag for CC / burn / hero-specific marks (never mislabel marks across heroes!)
  if (u.team === 'enemy') {
    const isStunned = u.statuses.some((s) => s.kind === 'stun' && s.remainingTicks > 0);
    const isSilenced = u.statuses.some((s) => s.kind === 'silence' && s.remainingTicks > 0);
    const isTaunted = u.statuses.some((s) => s.kind === 'taunt' && s.remainingTicks > 0);
    const isRooted = u.statuses.some((s) => s.kind === 'root' && s.remainingTicks > 0);
    const burnStatus = u.statuses.find((s) => s.kind === 'burn' && s.remainingTicks > 0);
    const markStatus = u.statuses.find((s) => s.kind === 'mark' && s.remainingTicks > 0);

    let markLabel = '';
    if (markStatus) {
      const markerHeroId =
        latestView.units.find((unit) => unit.id === markStatus.sourceId)?.heroId ?? activeHeroId;
      markLabel =
        markerHeroId === 'nightswallow'
          ? '衔羽'
          : markerHeroId === 'lanternkeeper'
            ? '余辉'
            : '裂浪';
    }

    const tag = isStunned
      ? '眩晕'
      : isSilenced
        ? '沉默'
        : isTaunted
          ? '嘲讽'
          : isRooted
            ? '定身'
            : burnStatus
              ? '星灼'
              : markLabel;
    if (tag) {
      ctx2d.save();
      ctx2d.font = '800 11px "Segoe UI", "Microsoft YaHei", sans-serif';
      ctx2d.textAlign = 'center';
      ctx2d.lineWidth = 3;
      ctx2d.strokeStyle = 'rgba(6, 10, 22, 0.95)';
      ctx2d.strokeText(tag, x, by - 4);
      ctx2d.fillStyle = isSilenced
        ? '#a5f3fc'
        : isTaunted || isStunned
          ? COLOR_AMBER_GOLD
          : burnStatus
            ? '#fef08a'
            : '#ffe494';
      ctx2d.fillText(tag, x, by - 4);
      ctx2d.restore();
    }
  }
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
  const vm = buildPlayerSkillBarFromWorld(latestView, {
    windplume:
      hero && activeHeroId === 'windplume'
        ? heroSystem.getWindplumeSnapshot(hero.id)
        : undefined,
    ironwall:
      hero && activeHeroId === 'ironwall'
        ? heroSystem.getIronwallSnapshot(hero.id)
        : undefined,
    tidebreaker:
      hero && activeHeroId === 'tidebreaker'
        ? heroSystem.getTidebreakerSnapshot(hero.id, hero)
        : undefined,
    nightswallow:
      hero && activeHeroId === 'nightswallow'
        ? heroSystem.getNightswallowSnapshot(hero.id, latestView.tick)
        : undefined,
    starspark:
      hero && activeHeroId === 'starspark'
        ? heroSystem.getStarsparkSnapshot(hero.id, latestView.tick)
        : undefined,
    lanternkeeper:
      hero && activeHeroId === 'lanternkeeper'
        ? heroSystem.getLanternkeeperSnapshot(hero.id, latestView.tick)
        : undefined,
    duskbell:
      hero && activeHeroId === 'duskbell'
        ? heroSystem.getDuskbellSnapshot(hero.id)
        : undefined,
    wayweaver:
      hero && activeHeroId === 'wayweaver'
        ? heroSystem.getWayweaverSnapshot(hero.id, hero.alive)
        : undefined,
    itemPassives: hero
      ? heroSystem.getItemPassivesSnapshot(hero, latestView.tick)
      : undefined,
  });
  if (vm) {
    skillBar.update(vm);
  }
  waveReadout.textContent = `第 ${latestView.wave} / ${latestView.maxWaves} 波`;
  goldReadout.textContent = `金币 ${latestView.economy.gold} · 击杀 ${latestView.economy.kills}`;
  beaconReadout.textContent = `烽火台 ${Math.round(beacon?.hp ?? 0)} / ${beacon?.maxHp ?? 2500}`;
  if (buildLoadoutMeta && hero) {
    const equippedNames = (hero.items ?? [])
      .map((id) => getItemDefinition(id)?.name ?? id)
      .join(' + ');
    const cdrPct = Math.round((hero.cooldownReduction ?? 0) * 100);
    const statBrief = `血 ${Math.round(hero.maxHp)} · 攻 ${Math.round(hero.attackDamage)} · 法 ${Math.round(hero.abilityPower)} · 抗 ${Math.round(hero.armor)}/${Math.round(hero.magicResist)} · 冷却 ${cdrPct}%`;
    const nextMeta = equippedNames ? `${equippedNames} ｜ ${statBrief}` : `裸装基线 ｜ ${statBrief}`;
    if (nextMeta !== lastLoadoutMetaText) {
      lastLoadoutMetaText = nextMeta;
      buildLoadoutMeta.textContent = nextMeta;
      buildLoadoutMeta.title = nextMeta;
    }
  }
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
    const rect = canvas.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      mouseScreen.x = ((e.clientX - rect.left) / rect.width) * VIEW_W;
      mouseScreen.y = ((e.clientY - rect.top) / rect.height) * VIEW_H;
    }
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

for (const heroId of ALL_SHOWCASE_HERO_IDS) {
  document.getElementById(`btn-hero-${heroId}`)?.addEventListener('click', (e) => {
    (e.currentTarget as HTMLButtonElement).blur();
    resetBattle(activeStartLevel, heroId);
  });
}

document.getElementById('btn-lv1')?.addEventListener('click', (e) => {
  (e.currentTarget as HTMLButtonElement).blur();
  resetBattle(1, activeHeroId);
});
document.getElementById('btn-lv6')?.addEventListener('click', (e) => {
  (e.currentTarget as HTMLButtonElement).blur();
  resetBattle(6, activeHeroId);
});
document.getElementById('btn-lv12')?.addEventListener('click', (e) => {
  (e.currentTarget as HTMLButtonElement).blur();
  resetBattle(12, activeHeroId);
});
document.getElementById('btn-build-none')?.addEventListener('click', (e) => {
  (e.currentTarget as HTMLButtonElement).blur();
  resetBattle(activeStartLevel, activeHeroId, 'none');
});
document.getElementById('btn-build-0')?.addEventListener('click', (e) => {
  (e.currentTarget as HTMLButtonElement).blur();
  resetBattle(activeStartLevel, activeHeroId, 'path0');
});
document.getElementById('btn-build-1')?.addEventListener('click', (e) => {
  (e.currentTarget as HTMLButtonElement).blur();
  resetBattle(activeStartLevel, activeHeroId, 'path1');
});

// Deterministic sandbox inspection bridge for browser playtesting
(window as unknown as Record<string, unknown>).__WINDPLUME_SANDBOX__ = {
  castSlot,
  resetBattle,
  setBuildLoadout: (mode: BuildLoadoutMode) => {
    resetBattle(activeStartLevel, activeHeroId, mode);
  },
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
  aimAtWorldPos: (x: number, y: number) => {
    mouseScreen.x = x - (camX - VIEW_W * 0.5);
    mouseScreen.y = y - (camY - VIEW_H * 0.5);
    return { x, y };
  },
  aimAtAllyTower: () => {
    const tower = latestView.units.find((u) => u.alive && u.team === 'ally' && u.kind === 'tower');
    if (!tower) return null;
    mouseScreen.x = tower.pos.x - (camX - VIEW_W * 0.5);
    mouseScreen.y = tower.pos.y - (camY - VIEW_H * 0.5);
    return { x: tower.pos.x, y: tower.pos.y };
  },
  getStarsparkQPreview: () => {
    const hero = getHeroUnit(latestView);
    if (!hero || activeHeroId !== 'starspark') return null;
    const ssSnap = heroSystem.getStarsparkSnapshot(hero.id, latestView.tick);
    return computeStarsparkQPreview(
      hero,
      latestView.units,
      screenToWorld(mouseScreen),
      latestView.mapWidth,
      latestView.mapHeight,
      ssSnap.burnStacksByTarget,
    );
  },
  getStarsparkWPreview: () => {
    const hero = getHeroUnit(latestView);
    if (!hero || activeHeroId !== 'starspark') return null;
    const ssSnap = heroSystem.getStarsparkSnapshot(hero.id, latestView.tick);
    return computeStarsparkWPreview(
      hero,
      latestView.units,
      screenToWorld(mouseScreen),
      latestView.mapWidth,
      latestView.mapHeight,
      ssSnap.burnStacksByTarget,
    );
  },
  getStarsparkEPreview: () => {
    const hero = getHeroUnit(latestView);
    if (!hero || activeHeroId !== 'starspark') return null;
    const ssSnap = heroSystem.getStarsparkSnapshot(hero.id, latestView.tick);
    return computeStarsparkEPreview(
      hero,
      latestView.units,
      screenToWorld(mouseScreen),
      latestView.mapWidth,
      latestView.mapHeight,
      getM0PlayBounds(latestView),
      ssSnap.burnStacksByTarget,
    );
  },
  getStarsparkRPreview: () => {
    const hero = getHeroUnit(latestView);
    if (!hero || activeHeroId !== 'starspark') return null;
    const ssSnap = heroSystem.getStarsparkSnapshot(hero.id, latestView.tick);
    return computeStarsparkRPreview(
      hero,
      latestView.units,
      screenToWorld(mouseScreen),
      latestView.mapWidth,
      latestView.mapHeight,
      ssSnap.burnStacksByTarget,
    );
  },
  getStarsparkCueLog: () => starsparkCueLog.map((c) => ({ ...c })),
  getTidebreakerQPreview: () => {
    const hero = getHeroUnit(latestView);
    if (!hero || activeHeroId !== 'tidebreaker') return null;
    const tbSnap = heroSystem.getTidebreakerSnapshot(hero.id, hero);
    return computeTidebreakerQPreview(
      hero,
      latestView.units,
      tbSnap.q2Ready,
      screenToWorld(mouseScreen),
      latestView.mapWidth,
      latestView.mapHeight,
      getM0PlayBounds(latestView),
    );
  },
  getTidebreakerWPreview: () => {
    const hero = getHeroUnit(latestView);
    if (!hero || activeHeroId !== 'tidebreaker') return null;
    const tbSnap = heroSystem.getTidebreakerSnapshot(hero.id, hero);
    return computeTidebreakerWPreview(hero, latestView.units, tbSnap.stanceStoredDamage);
  },
  getTidebreakerEPreview: () => {
    const hero = getHeroUnit(latestView);
    if (!hero || activeHeroId !== 'tidebreaker') return null;
    return computeTidebreakerEPreview(
      hero,
      latestView.units,
      screenToWorld(mouseScreen),
      latestView.mapWidth,
      latestView.mapHeight,
      getM0PlayBounds(latestView),
    );
  },
  getTidebreakerRPreview: () => {
    const hero = getHeroUnit(latestView);
    if (!hero || activeHeroId !== 'tidebreaker') return null;
    return computeTidebreakerRPreview(hero, latestView.units, screenToWorld(mouseScreen));
  },
  getTidebreakerCueLog: () => tidebreakerCueLog.map((c) => ({ ...c })),
  getLanternkeeperQPreview: () => {
    const hero = getHeroUnit(latestView);
    if (!hero || activeHeroId !== 'lanternkeeper') return null;
    return computeLanternkeeperQPreview(
      hero,
      latestView.units,
      screenToWorld(mouseScreen),
      latestView.mapWidth,
      latestView.mapHeight,
    );
  },
  getLanternkeeperWPreview: () => {
    const hero = getHeroUnit(latestView);
    if (!hero || activeHeroId !== 'lanternkeeper') return null;
    return computeLanternkeeperWPreview(hero, latestView.units, screenToWorld(mouseScreen));
  },
  getLanternkeeperEPreview: () => {
    const hero = getHeroUnit(latestView);
    if (!hero || activeHeroId !== 'lanternkeeper') return null;
    return computeLanternkeeperEPreview(
      hero,
      latestView.units,
      screenToWorld(mouseScreen),
      latestView.mapWidth,
      latestView.mapHeight,
    );
  },
  getLanternkeeperRPreview: () => {
    const hero = getHeroUnit(latestView);
    if (!hero || activeHeroId !== 'lanternkeeper') return null;
    return computeLanternkeeperRPreview(hero, latestView.units);
  },
  triggerLanternClutchBurst: (amount = 520) => {
    if (activeHeroId !== 'lanternkeeper') return false;
    pendingLanternClutchBurst = Math.max(100, Math.round(amount));
    return true;
  },
  getLanternCueLog: () => lanternCueLog.map((c) => ({ ...c })),
  getIronwallQPreview: () => {
    const hero = getHeroUnit(latestView);
    if (!hero || activeHeroId !== 'ironwall') return null;
    return computeIronwallQPreview(
      hero,
      latestView.units,
      screenToWorld(mouseScreen),
      latestView.mapWidth,
      latestView.mapHeight,
      getM0PlayBounds(latestView),
    );
  },
  getIronwallWPreview: () => {
    const hero = getHeroUnit(latestView);
    if (!hero || activeHeroId !== 'ironwall') return null;
    return computeIronwallWPreview(hero, latestView.units);
  },
  getIronwallEPreview: () => {
    const hero = getHeroUnit(latestView);
    if (!hero || activeHeroId !== 'ironwall') return null;
    return computeIronwallEPreview(hero, latestView.units);
  },
  getIronwallRPreview: () => {
    const hero = getHeroUnit(latestView);
    if (!hero || activeHeroId !== 'ironwall') return null;
    return computeIronwallRPreview(hero, latestView.units);
  },
  getIronwallCueLog: () => ironwallCueLog.map((c) => ({ ...c })),
  getWindplumeQPreview: () => {
    const hero = getHeroUnit(latestView);
    if (!hero || activeHeroId !== 'windplume') return null;
    return computeWindplumeQPreview(hero, latestView.units, screenToWorld(mouseScreen));
  },
  getWindplumeWPreview: () => {
    const hero = getHeroUnit(latestView);
    if (!hero || activeHeroId !== 'windplume') return null;
    return computeWindplumeWPreview(
      hero,
      latestView.units,
      screenToWorld(mouseScreen),
      latestView.mapWidth,
      latestView.mapHeight,
      getM0PlayBounds(latestView),
    );
  },
  getWindplumeEPreview: () => {
    const hero = getHeroUnit(latestView);
    if (!hero || activeHeroId !== 'windplume') return null;
    return computeWindplumeEPreview(hero, latestView.units);
  },
  getWindplumeRPreview: () => {
    const hero = getHeroUnit(latestView);
    if (!hero || activeHeroId !== 'windplume') return null;
    return computeWindplumeRPreview(hero, latestView.units, screenToWorld(mouseScreen));
  },
  getWindplumeCueLog: () => windplumeCueLog.map((c) => ({ ...c })),
  setAutoAttack: (enabled: boolean) => {
    mouseDown = Boolean(enabled);
  },
  getNightswallowQPreview: () => {
    const hero = getHeroUnit(latestView);
    if (!hero || activeHeroId !== 'nightswallow') return null;
    return computeNightswallowQPreview(hero, latestView.units, screenToWorld(mouseScreen));
  },
  getNightswallowEPreview: () => {
    const hero = getHeroUnit(latestView);
    if (!hero || activeHeroId !== 'nightswallow') return null;
    return computeNightswallowEPreview(hero, latestView.units);
  },
  getNightswallowWPreview: () => {
    const hero = getHeroUnit(latestView);
    if (!hero || activeHeroId !== 'nightswallow') return null;
    return computeNightswallowWBlinkPreview(
      hero,
      screenToWorld(mouseScreen),
      latestView.units,
      hero.magicPen ?? 0,
      latestView.mapWidth,
      latestView.mapHeight,
      undefined,
      getM0PlayBounds(latestView),
    );
  },
  getNightswallowRPreview: () => {
    const hero = getHeroUnit(latestView);
    if (!hero || activeHeroId !== 'nightswallow') return null;
    const target = findNightswallowRTarget(hero, screenToWorld(mouseScreen));
    if (!target) return null;
    const nsSnap = heroSystem.getNightswallowSnapshot(hero.id, latestView.tick);
    return {
      targetId: target.id,
      targetHp: target.hp,
      targetMaxHp: target.maxHp,
      ...computeNightswallowRExecuteThreshold(
        hero,
        target,
        hero.armorPen ?? 0,
        hero.magicPen ?? 0,
        nsSnap.featherReady,
        getM0PlayBounds(latestView),
      ),
    };
  },
  getDuskbellQPreview: () => {
    const hero = getHeroUnit(latestView);
    if (!hero || activeHeroId !== 'duskbell') return null;
    return computeDuskbellQPreview(hero, screenToWorld(mouseScreen), latestView.units);
  },
  getDuskbellWPreview: () => {
    const hero = getHeroUnit(latestView);
    if (!hero || activeHeroId !== 'duskbell') return null;
    return computeDuskbellWPreview(hero, latestView.units);
  },
  getDuskbellEPreview: () => {
    const hero = getHeroUnit(latestView);
    if (!hero || activeHeroId !== 'duskbell') return null;
    return computeDuskbellEPreview(hero, screenToWorld(mouseScreen), latestView.units);
  },
  getDuskbellRPreview: () => {
    const hero = getHeroUnit(latestView);
    if (!hero || activeHeroId !== 'duskbell') return null;
    return computeDuskbellRPreview(hero, screenToWorld(mouseScreen), latestView.units);
  },
  getWayweaverQPreview: () => {
    const hero = getHeroUnit(latestView);
    if (!hero || activeHeroId !== 'wayweaver') return null;
    return computeWayweaverQPreview(
      hero,
      latestView.units,
      screenToWorld(mouseScreen),
      latestView.mapWidth,
      latestView.mapHeight,
    );
  },
  getWayweaverWPreview: () => {
    const hero = getHeroUnit(latestView);
    if (!hero || activeHeroId !== 'wayweaver') return null;
    return computeWayweaverWPreview(
      hero,
      latestView.units,
      screenToWorld(mouseScreen),
      latestView.mapWidth,
      latestView.mapHeight,
    );
  },
  getWayweaverEPreview: () => {
    const hero = getHeroUnit(latestView);
    if (!hero || activeHeroId !== 'wayweaver') return null;
    return computeWayweaverEPreview(
      hero,
      latestView.units,
      screenToWorld(mouseScreen),
      latestView.mapWidth,
      latestView.mapHeight,
    );
  },
  getWayweaverRPreview: () => {
    const hero = getHeroUnit(latestView);
    if (!hero || activeHeroId !== 'wayweaver') return null;
    return computeWayweaverRPreview(
      hero,
      latestView.units,
      screenToWorld(mouseScreen),
      latestView.mapWidth,
      latestView.mapHeight,
    );
  },
  getState: () => {
    const hero = getHeroUnit(latestView);
    const tower = latestView.units.find((u) => u.kind === 'tower' && u.team === 'ally');
    return {
      heroId: activeHeroId,
      tick: latestView.tick,
      wave: latestView.wave,
      gold: latestView.economy.gold,
      kills: latestView.economy.kills,
      heroLevel: hero?.level ?? 1,
      buildLoadout: activeBuildLoadout,
      heroItems: [...(hero?.items ?? [])],
      heroCooldownReduction: hero?.cooldownReduction ?? 0,
      heroHp: hero?.hp ?? 0,
      heroShield: hero?.shield ?? 0,
      towerShield: tower?.shield ?? 0,
      heroMana: hero?.mana ?? 0,
      heroPos: hero ? { ...hero.pos } : null,
      cooldowns: hero?.skillCooldownTicks ? { ...hero.skillCooldownTicks } : null,
      tauntedEnemies: latestView.units.filter(
        (u) => u.alive && u.team === 'enemy' && u.statuses.some((s) => s.kind === 'taunt'),
      ).length,
      windplume: hero && activeHeroId === 'windplume' ? heroSystem.getWindplumeSnapshot(hero.id) : null,
      ironwall: hero && activeHeroId === 'ironwall' ? heroSystem.getIronwallSnapshot(hero.id) : null,
      tidebreaker:
        hero && activeHeroId === 'tidebreaker'
          ? heroSystem.getTidebreakerSnapshot(hero.id, hero)
          : null,
      nightswallow:
        hero && activeHeroId === 'nightswallow'
          ? heroSystem.getNightswallowSnapshot(hero.id, latestView.tick)
          : null,
      starspark:
        hero && activeHeroId === 'starspark'
          ? heroSystem.getStarsparkSnapshot(hero.id, latestView.tick)
          : null,
      lanternkeeper:
        hero && activeHeroId === 'lanternkeeper'
          ? heroSystem.getLanternkeeperSnapshot(hero.id, latestView.tick)
          : null,
      duskbell:
        hero && activeHeroId === 'duskbell'
          ? heroSystem.getDuskbellSnapshot(hero.id)
          : null,
      wayweaver:
        hero && activeHeroId === 'wayweaver'
          ? heroSystem.getWayweaverSnapshot(hero.id, hero.alive)
          : null,
      enemyCount: latestView.units.filter((u) => u.alive && u.team === 'enemy').length,
      zoneCount: latestView.zones.length,
    };
  },
};

resetBattle(activeStartLevel, activeHeroId, activeBuildLoadout);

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
