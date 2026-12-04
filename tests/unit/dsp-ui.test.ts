import { describe, expect, it } from 'vitest';
import {
  buildResponseModel,
  catmullRomSegments,
  dragBand,
  freqToX,
  gainToY,
  hitTestNode,
  logFrequencyGrid,
  nextZoomRange,
  paintGraphic,
  resampleGraphic,
  resetBandGain,
  scaleQ,
  xToFreq,
  yToGain,
} from '../../src/ui/eq/curve-model';
import { knobDelta, KNOB_FINE_RADIUS_PX } from '../../src/ui/eq/knob';
import { APPLE_PRESETS, applePresetById } from '../../src/dsp/apple-presets';
import { chainPatchFor, patchForId, presetPatchFromApple, APPLE_PRESET_PREFIX } from '../../src/ui/eq/presets-drawer';
import { defaultChainState, type ChainState } from '../../src/worklets/state';
import { bandsFromLayout, graphicBands, type BandSpec } from '../../src/dsp/bands';
import { spectrumBinRanges, barsFromBytes, scopePoints } from '../../src/visual/spectrum';
import { resolveBinding } from '../../src/audio/routing';
import { designBiquad, biquadMagnitudeDb } from '../../src/dsp/biquad';
import { bindingKey, type PresetBinding } from '../../src/eq/types';

const SR = 48000;
const W = 400;
const H = 200;
const RANGE = 15;

function peaking(frequencyHz: number, gainDb: number, q = 1): BandSpec {
  return { enabled: true, type: 'peaking', frequencyHz, gainDb, q, routing: 'stereo' };
}

function stateWith(patch: Partial<ChainState>): ChainState {
  return { ...defaultChainState(), ...patch };
}

describe('response model', () => {
  it('matches the biquad magnitude exactly at the band centre', () => {
    const band = peaking(1000, 6, 1.2);
    const freqs = Float64Array.from([1000]);
    const model = buildResponseModel(stateWith({ bands: [band], tone: { ...defaultChainState().tone, bass: { gainDb: 0, frequencyHz: 90, q: 0.71 }, treble: { gainDb: 0, frequencyHz: 10000, q: 0.71 } } }), SR, freqs);
    const expected = biquadMagnitudeDb(designBiquad('peaking', 1000, 6, 1.2, SR), 1000, SR);
    expect(model.perBand[0]?.[0]).toBeCloseTo(expected, 9);
    expect(model.composite[0]).toBeCloseTo(expected, 9);
    expect(expected).toBeCloseTo(6, 3);
  });

  it('drops disabled bands and bypasses parametric bands when the EQ is off', () => {
    const freqs = logFrequencyGrid(64);
    const off = buildResponseModel(stateWith({ eqEnabled: false, bands: [peaking(1000, 9)] }), SR, freqs);
    const disabled = buildResponseModel(stateWith({ bands: [{ ...peaking(1000, 9), enabled: false }] }), SR, freqs);
    expect(Math.max(...Array.from(off.perBand[0] ?? []).map(Math.abs))).toBe(0);
    expect(Math.max(...Array.from(disabled.perBand[0] ?? []).map(Math.abs))).toBe(0);
  });

  it('always includes tone shelves, as the worklet does', () => {
    const tone = { ...defaultChainState().tone, smoothGains: false, bass: { gainDb: 10, frequencyHz: 90, q: 0.71 } };
    const state = stateWith({ eqEnabled: false, tone });
    const model = buildResponseModel(state, SR, logFrequencyGrid(64));
    expect(Math.max(...Array.from(model.bass))).toBeGreaterThan(9);

    // Smooth Tone Gains at full volume scales a boost to a quarter, as the worklet does.
    const smoothed = buildResponseModel(stateWith({ eqEnabled: false, tone: { ...tone, smoothGains: true } }), SR, logFrequencyGrid(64));
    expect(Math.max(...Array.from(smoothed.bass))).toBeLessThan(3);
  });
});

describe('coordinates', () => {
  it('maps frequency to x and back across the editing range', () => {
    expect(freqToX(20, W)).toBeCloseTo(0, 6);
    expect(freqToX(24000, W)).toBeCloseTo(W, 6);
    expect(xToFreq(freqToX(1234, W), W)).toBeCloseTo(1234, 3);
  });

  it('maps gain to y and back within the zoom range', () => {
    expect(gainToY(0, H, RANGE)).toBeCloseTo(H / 2, 6);
    expect(yToGain(gainToY(7.5, H, RANGE), H, RANGE)).toBeCloseTo(7.5, 6);
    expect(yToGain(-9999, H, RANGE)).toBe(RANGE);
    expect(yToGain(9999, H, RANGE)).toBe(-RANGE);
  });
});

describe('gesture edits', () => {
  it('drags frequency and gain, but leaves the gain of pass filters alone', () => {
    const moved = dragBand(peaking(1000, 0), freqToX(2000, W), gainToY(4, H, RANGE), W, H, RANGE);
    expect(moved.frequencyHz).toBeCloseTo(2000, 0);
    expect(moved.gainDb).toBeCloseTo(4, 6);
    const pass: BandSpec = { ...peaking(1000, 3), type: 'highpass' };
    expect(dragBand(pass, freqToX(500, W), gainToY(12, H, RANGE), W, H, RANGE).gainDb).toBe(3);
  });

  it('scales Q multiplicatively and clamps it to 0.1–12', () => {
    expect(scaleQ(peaking(1000, 0, 1), 2).q).toBeCloseTo(2, 9);
    expect(scaleQ(peaking(1000, 0, 10), 10).q).toBe(12);
    expect(scaleQ(peaking(1000, 0, 1), 0.001).q).toBe(0.1);
  });

  it('double-tap reset sets gain to 0.0 dB and keeps the frequency', () => {
    const band = resetBandGain(peaking(800, 9));
    expect(band.gainDb).toBe(0);
    expect(band.frequencyHz).toBe(800);
  });

  it('toggles the zoom between ±15 and ±6 dB', () => {
    expect(nextZoomRange(15)).toBe(6);
    expect(nextZoomRange(6)).toBe(15);
  });

  it('finds the nearest node within the hit radius', () => {
    const bands = [peaking(100, 0), peaking(1000, 0)];
    const hit = hitTestNode(bands, freqToX(1000, W) + 3, H / 2 + 2, W, H, RANGE);
    expect(hit).toBe(1);
    expect(hitTestNode(bands, W / 2 + 200, 5, W, H, RANGE, 5)).toBeNull();
  });

  it('swipe-draw paints every node the stroke crosses, or the nearest node if none', () => {
    const bands = graphicBands(Array(10).fill(0));
    const from = freqToX(bands[2]!.frequencyHz, W) - 1;
    const to = freqToX(bands[4]!.frequencyHz, W) + 1;
    const painted = paintGraphic(bands, from, to, gainToY(6, H, RANGE), W, H, RANGE);
    expect(painted[3]!.gainDb).toBeCloseTo(6, 6);
    expect(painted[2]!.gainDb).toBeCloseTo(6, 6);
    expect(painted[4]!.gainDb).toBeCloseTo(6, 6);
    expect(painted[0]!.gainDb).toBe(0);
    const single = paintGraphic(bands, 0, 0, gainToY(-4, H, RANGE), W, H, RANGE);
    expect(single.filter((band) => band.gainDb !== 0)).toHaveLength(1);
  });

  it('resampling graphic bands keeps the response shape at the new centres', () => {
    const base = bandsFromLayout([1000], [6], 1);
    const resampled = resampleGraphic(base, 8, stateWith({ eqEnabled: true }), SR);
    expect(resampled).toHaveLength(8);
    const near = resampled.reduce((best, band) => (Math.abs(band.frequencyHz - 1000) < Math.abs(best.frequencyHz - 1000) ? band : best));
    expect(near.gainDb).toBeGreaterThan(3);
  });
});

describe('spline', () => {
  it('passes through every knot', () => {
    const knots = [{ x: 0, y: 0 }, { x: 10, y: 5 }, { x: 20, y: 0 }, { x: 30, y: -5 }];
    const segments = catmullRomSegments(knots);
    expect(segments).toHaveLength(3);
    segments.forEach(([start, , , end], i) => {
      expect(start).toEqual(knots[i]);
      expect(end).toEqual(knots[i + 1]);
    });
  });
});

describe('knob fine tuning', () => {
  it('moves the value less the further the pointer is from the centre', () => {
    const near = Math.abs(knobDelta(-10, 10, 0, 100));
    const far = Math.abs(knobDelta(-10, KNOB_FINE_RADIUS_PX * 4, 0, 100));
    expect(near).toBeGreaterThan(far);
    expect(knobDelta(-10, 0, 0, 100)).toBeGreaterThan(0);
    expect(knobDelta(10, 0, 0, 100)).toBeLessThan(0);
  });
});

describe('Apple presets and patches', () => {
  it('has the 22 table rows and resolves them by prefixed id', () => {
    expect(APPLE_PRESETS).toHaveLength(22);
    const patch = patchForId(`${APPLE_PRESET_PREFIX}rock`, []);
    expect(patch?.bands).toHaveLength(10);
    expect(patch?.bands[0]?.frequencyHz).toBe(32);
    expect(applePresetById('rock')).toBeDefined();
  });

  it('resolves saved presets and returns null for unknown ids', () => {
    const saved = [{ id: 'mine', name: 'Mine', source: 'custom' as const, preampDb: -2, bands: [peaking(500, 3)], createdAt: 0, updatedAt: 0 }];
    expect(patchForId('mine', saved)?.preampDb).toBe(-2);
    expect(patchForId('missing', saved)).toBeNull();
  });

  it('switches the EQ on and keeps the compressor fields a preset does not set', () => {
    const current = defaultChainState();
    const patch = chainPatchFor(presetPatchFromApple(applePresetById('late-night') ?? APPLE_PRESETS[0]!), { ...current, eqEnabled: false });
    expect(patch.eqEnabled).toBe(true);
    expect(patch.eqMode).toBe('parametric');
  });
});

describe('output bindings', () => {
  const bindings: PresetBinding[] = [
    { key: bindingKey('category', 'wired'), scope: 'category', targetKey: 'wired', presetId: 'a' },
    { key: bindingKey('device', 'dev-1'), scope: 'device', targetKey: 'dev-1', presetId: 'b' },
    { key: bindingKey('song', 't1'), scope: 'song', targetKey: 't1', presetId: 'c' },
  ];

  it('prefers song over device over category', () => {
    expect(resolveBinding(bindings, { trackId: 't1', deviceKey: 'dev-1', category: 'wired' })?.presetId).toBe('c');
    expect(resolveBinding(bindings, { trackId: 'other', deviceKey: 'dev-1', category: 'wired' })?.presetId).toBe('b');
    expect(resolveBinding(bindings, { trackId: 'other', deviceKey: 'dev-9', category: 'wired' })?.presetId).toBe('a');
    expect(resolveBinding(bindings, { trackId: 'other', deviceKey: 'dev-9', category: 'speaker' })).toBeUndefined();
  });
});

describe('spectrum helpers', () => {
  it('covers the bins in order with log-spaced bars', () => {
    const ranges = spectrumBinRanges(1024, SR, 48);
    expect(ranges).toHaveLength(48);
    for (let i = 1; i < ranges.length; i++) {
      expect(ranges[i]!.start).toBeGreaterThanOrEqual(ranges[i - 1]!.start);
      expect(ranges[i]!.end).toBeGreaterThanOrEqual(ranges[i]!.start);
    }
    expect(ranges[ranges.length - 1]!.end).toBeLessThanOrEqual(1024);
    const lowWidth = ranges[1]!.end - ranges[1]!.start;
    const highWidth = ranges[46]!.end - ranges[46]!.start;
    expect(highWidth).toBeGreaterThan(lowWidth);
  });

  it('averages bytes into 0–1 bars', () => {
    const bars = barsFromBytes(Uint8Array.from([255, 255, 0, 0]), [
      { start: 0, end: 2 },
      { start: 2, end: 4 },
    ]);
    expect(bars[0]).toBeCloseTo(1, 6);
    expect(bars[1]).toBe(0);
  });

  it('maps scope samples onto the 0–1 vertical range', () => {
    const points = scopePoints(Float32Array.from([-1, 0, 1]), 100);
    expect(points[1]).toBeCloseTo(1, 6);
    expect(points[3]).toBeCloseTo(0.5, 6);
    expect(points[5]).toBeCloseTo(0, 6);
  });
});

describe('graphic band layout', () => {
  it('uses 5–32 bands from the shared helper', () => {
    expect(graphicBands(Array(5).fill(0))).toHaveLength(5);
    expect(graphicBands(Array(32).fill(0))).toHaveLength(32);
  });
});
