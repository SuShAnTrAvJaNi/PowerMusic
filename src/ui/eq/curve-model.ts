// Frequency-response model for the EQ cockpit. Every curve is computed from the same biquad
// coefficients the worklet runs (designBiquad + biquadMagnitudeDb), so the drawn curve is the
// audible response, not an approximation. This module is pure: it has no DOM or Web Audio use.
import { biquadMagnitudeDb, designBiquad, type FilterType } from '../../dsp/biquad';
import {
  BAND_GAIN_RANGE_DB,
  FREQUENCY_RANGE_HZ,
  Q_RANGE,
  clamp,
  graphicBands,
  logSpacedFrequencies,
  type BandSpec,
} from '../../dsp/bands';
import { effectiveToneGainDb } from '../../dsp/tone';
import type { ChainState, ToneShelf } from '../../worklets/state';

export const CURVE_POINTS = 256;
export const DEFAULT_SAMPLE_RATE = 48000;
export const ZOOM_RANGES_DB = [15, 6] as const;
export const PASS_TYPES: readonly FilterType[] = ['lowpass', 'highpass', 'bandpass'];
export const GRAPHIC_LAYOUT_HZ = { min: 20, max: 20000 } as const;

export interface Point {
  x: number;
  y: number;
}

export interface ResponseModel {
  freqs: Float64Array;
  // Summed dB response: enabled parametric bands plus both tone shelves.
  composite: Float64Array;
  // One translucent curve per band, aligned with the `bands` array. Disabled bands are all zero.
  perBand: Float64Array[];
  bass: Float64Array;
  treble: Float64Array;
}

// Logarithmic frequency grid over the full 20 Hz–24 kHz editing range.
export function logFrequencyGrid(count = CURVE_POINTS): Float64Array {
  const out = new Float64Array(count);
  const lo = Math.log10(FREQUENCY_RANGE_HZ.min);
  const hi = Math.log10(FREQUENCY_RANGE_HZ.max);
  for (let i = 0; i < count; i++) {
    out[i] = 10 ** (lo + ((hi - lo) * i) / (count - 1));
  }
  return out;
}

export function bandResponseDb(band: BandSpec, freqs: Float64Array, sampleRate: number): Float64Array {
  const out = new Float64Array(freqs.length);
  if (!band.enabled) return out;
  const coefficients = designBiquad(band.type, band.frequencyHz, band.gainDb, band.q, sampleRate);
  for (let i = 0; i < freqs.length; i++) {
    out[i] = biquadMagnitudeDb(coefficients, freqs[i] ?? 0, sampleRate);
  }
  return out;
}

export function shelfResponseDb(
  shelf: ToneShelf,
  type: 'lowshelf' | 'highshelf',
  freqs: Float64Array,
  sampleRate: number,
  smoothGains: boolean,
  volume: number,
): Float64Array {
  const gainDb = effectiveToneGainDb(shelf.gainDb, volume, smoothGains);
  const coefficients = designBiquad(type, shelf.frequencyHz, gainDb, shelf.q, sampleRate);
  const out = new Float64Array(freqs.length);
  for (let i = 0; i < freqs.length; i++) {
    out[i] = biquadMagnitudeDb(coefficients, freqs[i] ?? 0, sampleRate);
  }
  return out;
}

// Mirrors the worklet: parametric bands follow eqEnabled, and the tone shelves always apply.
export function buildResponseModel(
  state: ChainState,
  sampleRate = DEFAULT_SAMPLE_RATE,
  freqs: Float64Array = logFrequencyGrid(),
): ResponseModel {
  const composite = new Float64Array(freqs.length);
  const perBand = state.bands.map((band) => {
    if (!state.eqEnabled) return new Float64Array(freqs.length);
    return bandResponseDb(band, freqs, sampleRate);
  });
  for (const curve of perBand) {
    for (let i = 0; i < composite.length; i++) composite[i] = (composite[i] ?? 0) + (curve[i] ?? 0);
  }
  const bass = shelfResponseDb(state.tone.bass, 'lowshelf', freqs, sampleRate, state.tone.smoothGains, state.volume);
  const treble = shelfResponseDb(state.tone.treble, 'highshelf', freqs, sampleRate, state.tone.smoothGains, state.volume);
  for (let i = 0; i < composite.length; i++) {
    composite[i] = (composite[i] ?? 0) + (bass[i] ?? 0) + (treble[i] ?? 0);
  }
  return { freqs, composite, perBand, bass, treble };
}

// ---- Coordinates ---------------------------------------------------------------------------

const LOG_LO = Math.log10(FREQUENCY_RANGE_HZ.min);
const LOG_HI = Math.log10(FREQUENCY_RANGE_HZ.max);

export function freqToX(hz: number, width: number): number {
  return ((Math.log10(clamp(hz, FREQUENCY_RANGE_HZ.min, FREQUENCY_RANGE_HZ.max)) - LOG_LO) / (LOG_HI - LOG_LO)) * width;
}

export function xToFreq(x: number, width: number): number {
  const fraction = width > 0 ? clamp(x / width, 0, 1) : 0;
  return 10 ** (LOG_LO + fraction * (LOG_HI - LOG_LO));
}

export function gainToY(db: number, height: number, rangeDb: number): number {
  return height / 2 - (clamp(db, -rangeDb, rangeDb) / rangeDb) * (height / 2);
}

export function yToGain(y: number, height: number, rangeDb: number): number {
  if (height <= 0) return 0;
  return clamp(((height / 2 - y) / (height / 2)) * rangeDb, -rangeDb, rangeDb);
}

export function nodePoint(band: BandSpec, width: number, height: number, rangeDb: number): Point {
  return {
    x: freqToX(band.frequencyHz, width),
    y: gainToY(PASS_TYPES.includes(band.type) ? 0 : band.gainDb, height, rangeDb),
  };
}

// Index of the topmost enabled node within `radius` pixels, or null.
export function hitTestNode(
  bands: readonly BandSpec[],
  x: number,
  y: number,
  width: number,
  height: number,
  rangeDb: number,
  radius = 18,
): number | null {
  let best: number | null = null;
  let bestDistance = radius;
  bands.forEach((band, index) => {
    if (!band.enabled) return;
    const node = nodePoint(band, width, height, rangeDb);
    const distance = Math.hypot(node.x - x, node.y - y);
    if (distance <= bestDistance) {
      bestDistance = distance;
      best = index;
    }
  });
  return best;
}

// ---- Gesture edits (pure, so they can be unit tested) --------------------------------------

// Node drag sets frequency and gain. Pass filters keep their gain, since it has no effect on them.
export function dragBand(band: BandSpec, x: number, y: number, width: number, height: number, rangeDb: number): BandSpec {
  const next: BandSpec = {
    ...band,
    frequencyHz: clamp(xToFreq(x, width), FREQUENCY_RANGE_HZ.min, FREQUENCY_RANGE_HZ.max),
  };
  if (!PASS_TYPES.includes(band.type)) {
    next.gainDb = clamp(yToGain(y, height, rangeDb), BAND_GAIN_RANGE_DB.min, BAND_GAIN_RANGE_DB.max);
  }
  return next;
}

// Two-finger pinch or wheel changes Q multiplicatively, so the change feels even across the range.
export function scaleQ(band: BandSpec, factor: number): BandSpec {
  if (!Number.isFinite(factor) || factor <= 0) return band;
  return { ...band, q: clamp(band.q * factor, Q_RANGE.min, Q_RANGE.max) };
}

export function wheelFactor(deltaY: number): number {
  return Math.exp(-clamp(deltaY, -200, 200) * 0.002);
}

export function resetBandGain(band: BandSpec): BandSpec {
  return { ...band, gainDb: 0 };
}

export function nextZoomRange(currentDb: number): number {
  return currentDb === ZOOM_RANGES_DB[0] ? ZOOM_RANGES_DB[1] : ZOOM_RANGES_DB[0];
}

// Swipe-draw in graphic mode. Every node the stroke crosses takes the pointer's gain. If the stroke
// does not cross a node, the nearest node takes it.
export function paintGraphic(
  bands: readonly BandSpec[],
  fromX: number,
  toX: number,
  y: number,
  width: number,
  height: number,
  rangeDb: number,
): BandSpec[] {
  const gain = clamp(yToGain(y, height, rangeDb), BAND_GAIN_RANGE_DB.min, BAND_GAIN_RANGE_DB.max);
  const low = Math.min(fromX, toX);
  const high = Math.max(fromX, toX);
  const nodeX = bands.map((band) => freqToX(band.frequencyHz, width));
  let touched = bands.map((_, index) => {
    const x = nodeX[index] ?? 0;
    return x >= low && x <= high;
  });
  if (!touched.some(Boolean) && bands.length > 0) {
    let nearest = 0;
    let distance = Number.POSITIVE_INFINITY;
    nodeX.forEach((x, index) => {
      const d = Math.abs(x - toX);
      if (d < distance) {
        distance = d;
        nearest = index;
      }
    });
    touched = bands.map((_, index) => index === nearest);
  }
  return bands.map((band, index) => (touched[index] ? { ...band, gainDb: gain } : band));
}

// Builds a graphic layout of `count` bands. Each band starts at the current response's level at its
// centre frequency, so switching the count keeps the curve shape.
export function resampleGraphic(
  bands: readonly BandSpec[],
  count: number,
  state: Pick<ChainState, 'eqEnabled' | 'volume'>,
  sampleRate = DEFAULT_SAMPLE_RATE,
): BandSpec[] {
  const centres = logSpacedFrequencies(count, GRAPHIC_LAYOUT_HZ.min, GRAPHIC_LAYOUT_HZ.max);
  const freqs = Float64Array.from(centres);
  const composite = new Float64Array(freqs.length);
  if (state.eqEnabled) {
    for (const band of bands) {
      const curve = bandResponseDb(band, freqs, sampleRate);
      for (let i = 0; i < composite.length; i++) composite[i] = (composite[i] ?? 0) + (curve[i] ?? 0);
    }
  }
  const gains = Array.from(composite, (db) => clamp(db, BAND_GAIN_RANGE_DB.min, BAND_GAIN_RANGE_DB.max));
  return graphicBands(gains, GRAPHIC_LAYOUT_HZ.min, GRAPHIC_LAYOUT_HZ.max);
}

// ---- Spline -----------------------------------------------------------------------------------

export type BezierSegment = [Point, Point, Point, Point];

// Catmull-Rom through the points, expressed as cubic Bézier segments. The curve passes through each
// point, so the drawn spline never overshoots the computed response by more than the knots allow.
export function catmullRomSegments(points: readonly Point[]): BezierSegment[] {
  const segments: BezierSegment[] = [];
  const n = points.length;
  if (n < 2) return segments;
  for (let i = 0; i < n - 1; i++) {
    const p0 = points[Math.max(0, i - 1)] ?? points[i]!;
    const p1 = points[i]!;
    const p2 = points[i + 1]!;
    const p3 = points[Math.min(n - 1, i + 2)] ?? p2;
    const c1 = { x: p1.x + (p2.x - p0.x) / 6, y: p1.y + (p2.y - p0.y) / 6 };
    const c2 = { x: p2.x - (p3.x - p1.x) / 6, y: p2.y - (p3.y - p1.y) / 6 };
    segments.push([p1, c1, c2, p2]);
  }
  return segments;
}

// Knot points for the summed curve, sampled from the response grid.
export function knotsFor(curve: Float64Array, width: number, height: number, rangeDb: number, stride = 4): Point[] {
  const freqs = logFrequencyGrid(curve.length);
  const knots: Point[] = [];
  for (let i = 0; i < curve.length; i += stride) {
    knots.push({ x: freqToX(freqs[i] ?? FREQUENCY_RANGE_HZ.min, width), y: gainToY(curve[i] ?? 0, height, rangeDb) });
  }
  const last = curve.length - 1;
  if (last % stride !== 0) {
    knots.push({ x: freqToX(freqs[last] ?? FREQUENCY_RANGE_HZ.max, width), y: gainToY(curve[last] ?? 0, height, rangeDb) });
  }
  return knots;
}
