import { describe, expect, it } from 'vitest';
import { graphicBands, graphicQ, logSpacedFrequencies, sanitizeBand, MAX_BANDS } from '../../src/dsp/bands';
import { effectiveToneGainDb, smoothToneScale } from '../../src/dsp/tone';
import { defaultChainState, sanitizeChainState } from '../../src/worklets/state';

describe('band sanitising', () => {
  it('clamps every field to its legal range', () => {
    const band = sanitizeBand({ type: 'peaking', frequencyHz: 1e6, gainDb: 40, q: 100, routing: 'left' });
    expect(band.frequencyHz).toBe(24000);
    expect(band.gainDb).toBe(15);
    expect(band.q).toBe(12);
    expect(band.routing).toBe('left');
  });

  it('replaces malformed fields with safe defaults', () => {
    const band = sanitizeBand({ type: 'warp', frequencyHz: Number.NaN, gainDb: 'loud', q: null, routing: 'both' });
    expect(band.type).toBe('peaking');
    expect(band.frequencyHz).toBe(1000);
    expect(band.gainDb).toBe(0);
    expect(band.routing).toBe('stereo');
  });
});

describe('graphic EQ layout', () => {
  it('accepts 5 to 32 bands and rejects others', () => {
    expect(() => graphicBands(Array.from({ length: 4 }, () => 0))).toThrow();
    expect(() => graphicBands(Array.from({ length: 33 }, () => 0))).toThrow();
    expect(graphicBands(Array.from({ length: 5 }, () => 0))).toHaveLength(5);
    expect(graphicBands(Array.from({ length: 32 }, () => 0))).toHaveLength(32);
  });

  it('spans the audible range with log spacing', () => {
    const frequencies = logSpacedFrequencies(11, 20, 20000);
    expect(frequencies[0]).toBeCloseTo(20, 6);
    expect(frequencies[10]).toBeCloseTo(20000, 3);
    expect(frequencies[5]! / frequencies[4]!).toBeCloseTo(frequencies[1]! / frequencies[0]!, 6);
  });

  it('uses a Q that makes adjacent one-octave bands cross near -3 dB', () => {
    expect(graphicQ(1)).toBeCloseTo(Math.SQRT2, 6);
  });
});

describe('Smooth Tone Gains', () => {
  it('leaves boosts untouched below the knee and reduces them near full volume', () => {
    expect(smoothToneScale(0.5)).toBe(1);
    expect(smoothToneScale(1)).toBeCloseTo(0.25, 6);
    let previous = 1;
    for (let v = 0; v <= 1; v += 0.05) {
      const scale = smoothToneScale(v);
      expect(scale).toBeLessThanOrEqual(previous + 1e-12);
      previous = scale;
    }
  });

  it('never scales cuts and can be disabled', () => {
    expect(effectiveToneGainDb(-5, 1, true)).toBe(-5);
    expect(effectiveToneGainDb(10, 1, true)).toBeCloseTo(2.5, 6);
    expect(effectiveToneGainDb(10, 1, false)).toBe(10);
  });
});

describe('chain state sanitising', () => {
  it('returns the default state for non-object input', () => {
    expect(sanitizeChainState(null)).toEqual(defaultChainState());
    expect(sanitizeChainState('garbage')).toEqual(defaultChainState());
  });

  it('caps the band count and clamps numeric fields', () => {
    const bands = Array.from({ length: MAX_BANDS + 10 }, () => ({ frequencyHz: 1000 }));
    const state = sanitizeChainState({ bands, volume: 5, preampDb: -99, balance: 3, sing: { amount: 2, mode: 'nope' } });
    expect(state.bands).toHaveLength(MAX_BANDS);
    expect(state.volume).toBe(1);
    expect(state.preampDb).toBe(-24);
    expect(state.balance).toBe(1);
    expect(state.sing).toEqual({ amount: 1, mode: 'spectral' });
  });

  it('clamps shelf frequency, gain and Q', () => {
    const state = sanitizeChainState({
      tone: {
        bass: { gainDb: 40, frequencyHz: 500, q: 9 },
        treble: { gainDb: -40, frequencyHz: 100, q: 0 },
      },
    });
    expect(state.tone.bass).toEqual({ gainDb: 22.5, frequencyHz: 250, q: 2 });
    expect(state.tone.treble).toEqual({ gainDb: -15, frequencyHz: 5000, q: 0.1 });
  });
});
