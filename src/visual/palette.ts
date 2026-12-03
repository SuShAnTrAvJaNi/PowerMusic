// Ambient palette extraction. Artwork pixels are grouped into hue sectors, weighted by chroma, and
// each sector's average becomes one mesh orb. Only the main thread touches canvases here.
import { clampMeshLightness, type Oklch, type Rgb, srgbToOklch } from './oklch';

export const ORB_COUNT = 4;

// Used when artwork is missing or too grey to produce a useful palette.
export const DEFAULT_PALETTE: readonly Oklch[] = [
  { l: 0.52, c: 0.14, h: 250 },
  { l: 0.5, c: 0.15, h: 330 },
  { l: 0.5, c: 0.12, h: 200 },
  { l: 0.56, c: 0.13, h: 40 },
];

const MIN_CHROMA = 0.02;
const MIN_L = 0.05;
const MAX_L = 0.98;

function circularMean(angles: readonly number[], weights: readonly number[]): number {
  let x = 0;
  let y = 0;
  angles.forEach((angle, index) => {
    const w = weights[index] ?? 0;
    x += w * Math.cos((angle * Math.PI) / 180);
    y += w * Math.sin((angle * Math.PI) / 180);
  });
  let degrees = (Math.atan2(y, x) * 180) / Math.PI;
  if (degrees < 0) degrees += 360;
  return degrees;
}

// Pure: takes sRGB pixels (0..1) and returns `count` mesh colours with clamped lightness.
export function dominantOklch(pixels: readonly Rgb[], count = ORB_COUNT): Oklch[] {
  const sectors = Array.from({ length: count }, () => ({
    weight: 0,
    lightness: 0,
    hues: [] as number[],
    weights: [] as number[],
  }));

  for (const [r, g, b] of pixels) {
    const colour = srgbToOklch(r, g, b);
    if (colour.c < MIN_CHROMA || colour.l < MIN_L || colour.l > MAX_L) continue;
    const sector = sectors[Math.floor((colour.h / 360) * count) % count];
    if (!sector) continue;
    sector.weight += colour.c;
    sector.lightness += colour.l * colour.c;
    sector.hues.push(colour.h);
    sector.weights.push(colour.c);
  }

  return sectors.map((sector, index) => {
    if (sector.weight === 0) return DEFAULT_PALETTE[index % DEFAULT_PALETTE.length]!;
    return clampMeshLightness({
      l: sector.lightness / sector.weight,
      c: Math.min(0.2, sector.weight / sector.hues.length),
      h: circularMean(sector.hues, sector.weights),
    });
  });
}

// Samples a decoded image into a small pixel grid and returns its palette.
export function paletteFromImage(source: CanvasImageSource, size = 32): Oklch[] {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return [...DEFAULT_PALETTE];
  context.drawImage(source, 0, 0, size, size);
  const data = context.getImageData(0, 0, size, size).data;
  const pixels: Rgb[] = [];
  for (let i = 0; i < data.length; i += 4) {
    pixels.push([(data[i] ?? 0) / 255, (data[i + 1] ?? 0) / 255, (data[i + 2] ?? 0) / 255]);
  }
  return dominantOklch(pixels);
}
