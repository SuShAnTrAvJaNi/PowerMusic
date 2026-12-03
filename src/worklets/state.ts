import { type BandSpec, MAX_BANDS, clamp, finiteOr, isRecord, sanitizeBand } from '../dsp/bands';

// Shared, serialisable description of the whole DSP chain. The main thread owns this object and
// posts a sanitised copy to the worklet. Every numeric field has a hard range so a malformed
// message can never drive a filter or compressor into an unstable state.

export type EqMode = 'parametric' | 'graphic';
export type SingMode = 'stem' | 'spectral';

export interface ToneShelf {
  gainDb: number;
  frequencyHz: number;
  q: number;
}

export interface ToneSettings {
  bass: ToneShelf;
  treble: ToneShelf;
  smoothGains: boolean;
}

export interface SingSettings {
  amount: number;
  mode: SingMode;
}

export interface EnhancerSettings {
  enabled: boolean;
}

export interface CompressorSettings {
  enabled: boolean;
  thresholdDb: number;
  ratio: number;
  attackMs: number;
  releaseMs: number;
  makeupDb: number;
  crossoverHz: number;
}

export interface LimiterSettings {
  enabled: boolean;
  ceilingDb: number;
  releaseMs: number;
}

export interface ChainState {
  volume: number;
  preampDb: number;
  soundCheckDb: number;
  sing: SingSettings;
  eqEnabled: boolean;
  eqMode: EqMode;
  increasedAccuracy: boolean;
  bands: BandSpec[];
  tone: ToneSettings;
  enhancer: EnhancerSettings;
  balance: number;
  compressor: CompressorSettings;
  limiter: LimiterSettings;
}

export const PREAMP_RANGE_DB = { min: -24, max: 24 } as const;
export const SOUND_CHECK_RANGE_DB = { min: -24, max: 24 } as const;
export const SHELF_Q_RANGE = { min: 0.1, max: 2 } as const;
export const DEFAULT_SHELF_Q = 0.71;
export const BASS_DEFAULT_HZ = 90;
export const TREBLE_DEFAULT_HZ = 10000;
export const BASS_RANGE = { frequency: { min: 20, max: 250 }, gain: { min: -22.5, max: 22.5 } } as const;
export const TREBLE_RANGE = { frequency: { min: 5000, max: 15000 }, gain: { min: -15, max: 15 } } as const;
export const COMPRESSOR_CROSSOVER_RANGE_HZ = { min: 20, max: 1000 } as const;

export const MESSAGE_TYPES = { state: 'state', volume: 'volume' } as const;

export type MainToWorklet =
  | { type: 'state'; state: ChainState }
  | { type: 'volume'; volume: number };

export type WorkletToMain =
  | { type: 'ready'; latencySamples: number }
  | { type: 'telemetry'; limiterGrDb: number; limiterHold: boolean };

export function defaultChainState(): ChainState {
  return {
    volume: 1,
    preampDb: 0,
    soundCheckDb: 0,
    sing: { amount: 0, mode: 'spectral' },
    eqEnabled: true,
    eqMode: 'parametric',
    increasedAccuracy: false,
    bands: [],
    tone: {
      bass: { gainDb: 0, frequencyHz: BASS_DEFAULT_HZ, q: DEFAULT_SHELF_Q },
      treble: { gainDb: 0, frequencyHz: TREBLE_DEFAULT_HZ, q: DEFAULT_SHELF_Q },
      smoothGains: true,
    },
    enhancer: { enabled: false },
    balance: 0,
    compressor: {
      enabled: false,
      thresholdDb: -20,
      ratio: 2,
      attackMs: 10,
      releaseMs: 120,
      makeupDb: 0,
      crossoverHz: 20,
    },
    limiter: { enabled: true, ceilingDb: 0, releaseMs: 60 },
  };
}

function sanitizeShelf(
  input: unknown,
  frequency: { min: number; max: number },
  gain: { min: number; max: number },
  fallbackHz: number,
): ToneShelf {
  const source = isRecord(input) ? input : {};
  return {
    gainDb: clamp(finiteOr(source.gainDb, 0), gain.min, gain.max),
    frequencyHz: clamp(finiteOr(source.frequencyHz, fallbackHz), frequency.min, frequency.max),
    q: clamp(finiteOr(source.q, DEFAULT_SHELF_Q), SHELF_Q_RANGE.min, SHELF_Q_RANGE.max),
  };
}

// Accepts any value from the message boundary and returns a fully valid ChainState.
export function sanitizeChainState(input: unknown): ChainState {
  const base = defaultChainState();
  const source = isRecord(input) ? input : {};
  const sing = isRecord(source.sing) ? source.sing : {};
  const tone = isRecord(source.tone) ? source.tone : {};
  const enhancer = isRecord(source.enhancer) ? source.enhancer : {};
  const compressor = isRecord(source.compressor) ? source.compressor : {};
  const limiter = isRecord(source.limiter) ? source.limiter : {};
  const rawBands = Array.isArray(source.bands) ? source.bands.slice(0, MAX_BANDS) : [];

  return {
    volume: clamp(finiteOr(source.volume, base.volume), 0, 1),
    preampDb: clamp(finiteOr(source.preampDb, base.preampDb), PREAMP_RANGE_DB.min, PREAMP_RANGE_DB.max),
    soundCheckDb: clamp(finiteOr(source.soundCheckDb, base.soundCheckDb), SOUND_CHECK_RANGE_DB.min, SOUND_CHECK_RANGE_DB.max),
    sing: {
      amount: clamp(finiteOr(sing.amount, 0), 0, 1),
      mode: sing.mode === 'stem' ? 'stem' : 'spectral',
    },
    eqEnabled: source.eqEnabled !== false,
    eqMode: source.eqMode === 'graphic' ? 'graphic' : 'parametric',
    increasedAccuracy: source.increasedAccuracy === true,
    bands: rawBands.map((band) => sanitizeBand(band)),
    tone: {
      bass: sanitizeShelf(tone.bass, BASS_RANGE.frequency, BASS_RANGE.gain, BASS_DEFAULT_HZ),
      treble: sanitizeShelf(tone.treble, TREBLE_RANGE.frequency, TREBLE_RANGE.gain, TREBLE_DEFAULT_HZ),
      smoothGains: tone.smoothGains !== false,
    },
    enhancer: { enabled: enhancer.enabled === true },
    balance: clamp(finiteOr(source.balance, 0), -1, 1),
    compressor: {
      enabled: compressor.enabled === true,
      thresholdDb: clamp(finiteOr(compressor.thresholdDb, base.compressor.thresholdDb), -60, 0),
      ratio: clamp(finiteOr(compressor.ratio, base.compressor.ratio), 1, 20),
      attackMs: clamp(finiteOr(compressor.attackMs, base.compressor.attackMs), 0.1, 500),
      releaseMs: clamp(finiteOr(compressor.releaseMs, base.compressor.releaseMs), 1, 3000),
      makeupDb: clamp(finiteOr(compressor.makeupDb, 0), 0, 24),
      crossoverHz: clamp(
        finiteOr(compressor.crossoverHz, base.compressor.crossoverHz),
        COMPRESSOR_CROSSOVER_RANGE_HZ.min,
        COMPRESSOR_CROSSOVER_RANGE_HZ.max,
      ),
    },
    limiter: {
      enabled: limiter.enabled !== false,
      ceilingDb: clamp(finiteOr(limiter.ceilingDb, base.limiter.ceilingDb), -12, 0),
      releaseMs: clamp(finiteOr(limiter.releaseMs, base.limiter.releaseMs), 1, 1000),
    },
  };
}
