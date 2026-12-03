import { describe, expect, it } from 'vitest';
import { clampMeshLightness, MESH_LIGHTNESS_RANGE, oklchToRgb, srgbToOklch } from '../../src/visual/oklch';
import { dominantOklch, DEFAULT_PALETTE, ORB_COUNT } from '../../src/visual/palette';

function closeTo(actual: readonly number[], expected: readonly number[], tolerance: number): void {
  expected.forEach((value, index) => {
    expect(Math.abs((actual[index] ?? NaN) - value)).toBeLessThan(tolerance);
  });
}

describe('OKLCH conversion', () => {
  it('maps achromatic colours to grey', () => {
    closeTo(oklchToRgb({ l: 1, c: 0, h: 0 }), [1, 1, 1], 0.002);
    closeTo(oklchToRgb({ l: 0, c: 0, h: 0 }), [0, 0, 0], 0.002);
  });

  it('maps the reference red to pure sRGB red', () => {
    closeTo(oklchToRgb({ l: 0.628, c: 0.2577, h: 29.23 }), [1, 0, 0], 0.01);
  });

  it('round-trips sRGB through OKLCH', () => {
    const colour = srgbToOklch(0.2, 0.5, 0.8);
    closeTo(oklchToRgb(colour), [0.2, 0.5, 0.8], 0.003);
  });

  it('gamut-maps out-of-range chroma into sRGB without clipping hue', () => {
    const [r, g, b] = oklchToRgb({ l: 0.5, c: 0.6, h: 150 });
    for (const value of [r, g, b]) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(1);
    }
    const back = srgbToOklch(r, g, b);
    expect(Math.abs(back.h - 150)).toBeLessThan(3);
  });

  it('clamps mesh lightness to the contrast range', () => {
    expect(clampMeshLightness({ l: 0.9, c: 0.1, h: 0 }).l).toBe(MESH_LIGHTNESS_RANGE.max);
    expect(clampMeshLightness({ l: 0.05, c: 0.1, h: 0 }).l).toBe(MESH_LIGHTNESS_RANGE.min);
  });
});

describe('palette extraction', () => {
  it('returns defaults for an empty or grey image', () => {
    const grey = Array.from({ length: 100 }, () => [0.5, 0.5, 0.5] as const);
    expect(dominantOklch(grey)).toEqual(DEFAULT_PALETTE.map((colour) => expect.objectContaining({ h: colour.h })));
    expect(dominantOklch([])).toHaveLength(ORB_COUNT);
  });

  it('separates a red and a blue region into different orbs', () => {
    const red = Array.from({ length: 200 }, () => [0.9, 0.1, 0.1] as const);
    const blue = Array.from({ length: 200 }, () => [0.1, 0.2, 0.9] as const);
    const palette = dominantOklch([...red, ...blue]);
    const hues = palette.filter((colour) => colour.c > 0.05).map((colour) => Math.round(colour.h));
    expect(hues.length).toBeGreaterThanOrEqual(2);
    for (const colour of palette) {
      expect(colour.l).toBeGreaterThanOrEqual(MESH_LIGHTNESS_RANGE.min);
      expect(colour.l).toBeLessThanOrEqual(MESH_LIGHTNESS_RANGE.max);
    }
  });
});
