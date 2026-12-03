import { describe, expect, it } from 'vitest';
import {
  automixFactor,
  bassSwapCutoffHz,
  clampCrossfade,
  effectiveCrossfade,
  equalPowerCurves,
  estimateBpm,
  transitionStartSec,
  wsolaStretch,
} from '../../src/audio/automix';
import { handleAnalysisRequest } from '../../src/audio/analysis.worker';

const SR = 8000;

function clickTrack(bpm: number, seconds: number): Float32Array {
  const out = new Float32Array(Math.round(SR * seconds));
  const period = Math.round((60 / bpm) * SR);
  const burst = Math.round(0.01 * SR);
  for (let start = 0; start < out.length; start += period) {
    for (let i = 0; i < burst && start + i < out.length; i++) {
      out[start + i] = Math.sin((2 * Math.PI * 1000 * i) / SR) * Math.exp((-5 * i) / burst);
    }
  }
  return out;
}

function sine(frequency: number, sampleRate: number, seconds: number): Float32Array {
  const out = new Float32Array(Math.round(sampleRate * seconds));
  for (let i = 0; i < out.length; i++) out[i] = Math.sin((2 * Math.PI * frequency * i) / sampleRate);
  return out;
}

function crossingsPerSecond(samples: Float32Array, sampleRate: number): number {
  let crossings = 0;
  for (let i = 1; i < samples.length; i++) {
    if ((samples[i - 1] ?? 0) < 0 !== (samples[i] ?? 0) < 0) crossings++;
  }
  return crossings / (samples.length / sampleRate);
}

describe('crossfade timing', () => {
  it('clamps the requested crossfade to 0–12 s and rejects non-finite input', () => {
    expect(clampCrossfade(-3)).toBe(0);
    expect(clampCrossfade(30)).toBe(12);
    expect(clampCrossfade(Number.NaN)).toBe(0);
    expect(clampCrossfade(5)).toBe(5);
  });

  it('never fades longer than half of the shorter track', () => {
    expect(effectiveCrossfade(12, 5, 200)).toBe(2.5);
    expect(effectiveCrossfade(4, 60, 60)).toBe(4);
    expect(effectiveCrossfade(0, 60, 60)).toBe(0);
  });

  it('starts the incoming track at the crossfade point, or at the end when gapless', () => {
    expect(transitionStartSec(10, 4)).toBe(6);
    expect(transitionStartSec(10, 0)).toBe(10);
    expect(transitionStartSec(2, 5)).toBe(0);
  });
});

describe('equal-power curves', () => {
  it('keeps the summed power constant across the fade', () => {
    const { fadeIn, fadeOut } = equalPowerCurves(128);
    expect(fadeIn[0]).toBeCloseTo(0);
    expect(fadeOut[0]).toBeCloseTo(1);
    expect(fadeIn[127]).toBeCloseTo(1);
    expect(fadeOut[127]).toBeCloseTo(0);
    for (let i = 0; i < 128; i++) {
      const power = (fadeIn[i] ?? 0) ** 2 + (fadeOut[i] ?? 0) ** 2;
      expect(power).toBeCloseTo(1, 6);
    }
  });
});

describe('bass swap', () => {
  it('moves the 24 dB/oct cutoff exponentially from 20 Hz to 200 Hz', () => {
    expect(bassSwapCutoffHz(0)).toBeCloseTo(20);
    expect(bassSwapCutoffHz(1)).toBeCloseTo(200);
    expect(bassSwapCutoffHz(0.5)).toBeCloseTo(Math.sqrt(20 * 200), 6);
    expect(bassSwapCutoffHz(-1)).toBeCloseTo(20);
    expect(bassSwapCutoffHz(2)).toBeCloseTo(200);
  });
});

describe('AutoMix tempo alignment', () => {
  it('returns the tempo ratio within the allowed 8% stretch', () => {
    expect(automixFactor(120, 123)).toBeCloseTo(1.025, 6);
  });

  it('leaves the tempo alone when a BPM is unknown or the change is too large', () => {
    expect(automixFactor(null, 120)).toBe(1);
    expect(automixFactor(100, null)).toBe(1);
    expect(automixFactor(100, 130)).toBe(1);
  });
});

describe('BPM estimation', () => {
  it('finds the tempo of a synthetic 120 BPM click track', () => {
    const bpm = estimateBpm(clickTrack(120, 20), SR);
    expect(bpm).not.toBeNull();
    expect(Math.abs((bpm ?? 0) - 120)).toBeLessThan(2);
  });

  it('returns null for silence and very short audio', () => {
    expect(estimateBpm(new Float32Array(SR * 10), SR)).toBeNull();
    expect(estimateBpm(new Float32Array(100), SR)).toBeNull();
  });
});

describe('WSOLA time-stretch', () => {
  it('returns a copy when the factor is 1', () => {
    const input = sine(440, 16000, 0.5);
    const [out] = wsolaStretch([input], 1);
    expect(out?.length).toBe(input.length);
    expect(out?.[100]).toBeCloseTo(input[100] ?? 0, 6);
  });

  it('scales the length by the factor', () => {
    const input = sine(440, 16000, 2);
    const [out] = wsolaStretch([input], 1.05);
    expect(out).toBeDefined();
    const ratio = (out?.length ?? 0) / input.length;
    expect(Math.abs(ratio - 1.05)).toBeLessThan(0.01);
  });

  it('preserves pitch while changing duration', () => {
    const input = sine(440, 16000, 2);
    const [out] = wsolaStretch([input], 1.06);
    expect(out).toBeDefined();
    const rate = crossingsPerSecond(out ?? new Float32Array(0), 16000);
    // A 440 Hz sine crosses zero 880 times per second.
    expect(Math.abs(rate - 880) / 880).toBeLessThan(0.03);
  });

  it('keeps every channel the same length', () => {
    const left = sine(300, 16000, 1);
    const right = sine(500, 16000, 1);
    const [a, b] = wsolaStretch([left, right], 0.95);
    expect(a?.length).toBe(b?.length);
  });
});

describe('analysis worker handler', () => {
  it('returns loudness, peak and BPM for an analyze request', () => {
    const channels = [clickTrack(120, 12), clickTrack(120, 12)];
    const { response, transfer } = handleAnalysisRequest({
      type: 'analyze',
      id: 7,
      sampleRate: SR,
      channels,
    });
    expect(transfer).toEqual([]);
    expect(response.type).toBe('analysis');
    if (response.type !== 'analysis') return;
    expect(response.id).toBe(7);
    expect(response.bpm).not.toBeNull();
    expect(Number.isFinite(response.truePeakDb)).toBe(true);
  });

  it('returns stretched channels with transferable buffers', () => {
    const { response, transfer } = handleAnalysisRequest({
      type: 'stretch',
      id: 9,
      factor: 1.02,
      channels: [sine(440, 16000, 1)],
    });
    expect(response.type).toBe('stretched');
    expect(transfer).toHaveLength(1);
  });
});
