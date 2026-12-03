import { type FilterType } from './biquad';

export const MAX_BANDS = 64;
export const GRAPHIC_MIN_BANDS = 5;
export const GRAPHIC_MAX_BANDS = 32;
export const FREQUENCY_RANGE_HZ = { min: 20, max: 24000 } as const;
export const Q_RANGE = { min: 0.1, max: 12 } as const;
export const BAND_GAIN_RANGE_DB = { min: -15, max: 15 } as const;
export const DEFAULT_Q = 0.71;

export type ChannelRouting = 'stereo' | 'left' | 'right';

export interface BandSpec {
  enabled: boolean;
  type: FilterType;
  frequencyHz: number;
  gainDb: number;
  q: number;
  routing: ChannelRouting;
}

const FILTER_TYPES: readonly FilterType[] = ['peaking', 'lowshelf', 'highshelf', 'lowpass', 'highpass', 'bandpass'];
const ROUTINGS: readonly ChannelRouting[] = ['stereo', 'left', 'right'];

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isFilterType(value: unknown): value is FilterType {
  return typeof value === 'string' && (FILTER_TYPES as readonly string[]).includes(value);
}

export function isChannelRouting(value: unknown): value is ChannelRouting {
  return typeof value === 'string' && (ROUTINGS as readonly string[]).includes(value);
}

// Clamps every field to its legal range. Used at every boundary where band data crosses in.
export function sanitizeBand(input: unknown): BandSpec {
  const source = isRecord(input) ? input : {};
  return {
    enabled: source.enabled !== false,
    type: isFilterType(source.type) ? source.type : 'peaking',
    frequencyHz: clamp(finiteOr(source.frequencyHz, 1000), FREQUENCY_RANGE_HZ.min, FREQUENCY_RANGE_HZ.max),
    gainDb: clamp(finiteOr(source.gainDb, 0), BAND_GAIN_RANGE_DB.min, BAND_GAIN_RANGE_DB.max),
    q: clamp(finiteOr(source.q, DEFAULT_Q), Q_RANGE.min, Q_RANGE.max),
    routing: isChannelRouting(source.routing) ? source.routing : 'stereo',
  };
}

// Log-spaced centre frequencies from startHz to endHz, inclusive.
export function logSpacedFrequencies(count: number, startHz: number, endHz: number): number[] {
  if (count === 1) return [startHz];
  const ratio = endHz / startHz;
  return Array.from({ length: count }, (_, index) => startHz * ratio ** (index / (count - 1)));
}

// Constant-Q bandwidth that makes adjacent graphic bands cross at -3 dB.
export function graphicQ(spacingOctaves: number): number {
  if (spacingOctaves <= 0) return Q_RANGE.max;
  const factor = 2 ** spacingOctaves;
  return clamp(Math.sqrt(factor) / (factor - 1), Q_RANGE.min, Q_RANGE.max);
}

export function bandsFromLayout(frequencies: readonly number[], gainsDb: readonly number[], q: number): BandSpec[] {
  if (frequencies.length !== gainsDb.length) {
    throw new Error('Band layout needs one gain per frequency');
  }
  return frequencies.map((frequencyHz, index) =>
    sanitizeBand({
      enabled: true,
      type: 'peaking',
      frequencyHz,
      gainDb: gainsDb[index],
      q,
      routing: 'stereo',
    }),
  );
}

// Graphic EQ: 5 to 32 peaking bands at log-spaced centres with spacing-derived Q.
export function graphicBands(gainsDb: readonly number[], startHz = 20, endHz = 20000): BandSpec[] {
  const count = gainsDb.length;
  if (!Number.isInteger(count) || count < GRAPHIC_MIN_BANDS || count > GRAPHIC_MAX_BANDS) {
    throw new Error(`Graphic EQ needs ${GRAPHIC_MIN_BANDS} to ${GRAPHIC_MAX_BANDS} bands, got ${count}`);
  }
  const frequencies = logSpacedFrequencies(count, startHz, endHz);
  const spacing = Math.log2(endHz / startHz) / (count - 1);
  return bandsFromLayout(frequencies, gainsDb, graphicQ(spacing));
}
