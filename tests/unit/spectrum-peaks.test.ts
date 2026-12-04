import { describe, expect, it } from 'vitest';
import { PEAK_FALL_PER_SEC, updatePeakCaps } from '../../src/visual/spectrum';

describe('spectrum peak caps', () => {
  it('rises immediately to a louder bar', () => {
    const caps = updatePeakCaps(new Float32Array(0), new Float32Array([0.2, 0.9]), 0.016);
    expect(caps[0]).toBeCloseTo(0.2, 6);
    expect(caps[1]).toBeCloseTo(0.9, 6);
  });

  it('falls at the configured rate per second once the bar drops', () => {
    let caps = updatePeakCaps(new Float32Array(0), new Float32Array([1]), 0);
    caps = updatePeakCaps(caps, new Float32Array([0]), 0.5);
    expect(caps[0]).toBeCloseTo(1 - PEAK_FALL_PER_SEC * 0.5, 6);
  });

  it('gives the same total fall for one long frame as for several short frames', () => {
    const start = new Float32Array([1]);
    const oneStep = updatePeakCaps(start, new Float32Array([0]), 0.3);
    let stepped = start;
    for (let i = 0; i < 3; i++) stepped = updatePeakCaps(stepped, new Float32Array([0]), 0.1);
    expect(stepped[0]).toBeCloseTo(oneStep[0] ?? NaN, 6);
  });

  it('never falls below the current bar', () => {
    let caps = updatePeakCaps(new Float32Array(0), new Float32Array([1]), 0);
    caps = updatePeakCaps(caps, new Float32Array([0.6]), 10);
    expect(caps[0]).toBeCloseTo(0.6, 6);
  });

  it('never goes negative', () => {
    let caps = updatePeakCaps(new Float32Array(0), new Float32Array([0.3]), 0);
    caps = updatePeakCaps(caps, new Float32Array([0]), 100);
    expect(caps[0]).toBe(0);
  });

  it('clamps bars outside 0..1', () => {
    const caps = updatePeakCaps(new Float32Array(0), new Float32Array([2, -1]), 0);
    expect(Array.from(caps)).toEqual([1, 0]);
  });

  it('reuses the array when the bar count is unchanged and resets it when the count changes', () => {
    const first = updatePeakCaps(new Float32Array(0), new Float32Array([0.5, 0.5]), 0);
    const same = updatePeakCaps(first, new Float32Array([0.1, 0.1]), 0.01);
    expect(same).toBe(first);
    const resized = updatePeakCaps(first, new Float32Array([0.1, 0.1, 0.1]), 0.01);
    expect(resized).not.toBe(first);
    expect(resized.length).toBe(3);
  });

  it('ignores a negative time step rather than raising caps', () => {
    let caps = updatePeakCaps(new Float32Array(0), new Float32Array([0.8]), 0);
    caps = updatePeakCaps(caps, new Float32Array([0]), -5);
    expect(caps[0]).toBeCloseTo(0.8, 6);
  });
});
