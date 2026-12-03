// OKLab / OKLCH colour conversion (Björn Ottosson's formulation) with gamut mapping to sRGB.
// Colours are Oklch { l: 0..1, c: >= 0, h: degrees }. RGB is sRGB, 0..1 and gamma-encoded.

export interface Oklch {
  l: number;
  c: number;
  h: number;
}

export type Rgb = readonly [number, number, number];

// Contrast clamp for ambient colours: keeps text placed on the mesh readable in both themes.
export const MESH_LIGHTNESS_RANGE = { min: 0.22, max: 0.58 } as const;

const GAMUT_EPSILON = 1e-4;
const GAMUT_BISECTIONS = 24;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function encodeSrgb(linear: number): number {
  const value = linear <= 0.0031308 ? 12.92 * linear : 1.055 * linear ** (1 / 2.4) - 0.055;
  return clamp(value, 0, 1);
}

function decodeSrgb(encoded: number): number {
  return encoded <= 0.04045 ? encoded / 12.92 : ((encoded + 0.055) / 1.055) ** 2.4;
}

export function oklchToLinearSrgb({ l, c, h }: Oklch): [number, number, number] {
  const radians = (h * Math.PI) / 180;
  const a = c * Math.cos(radians);
  const b = c * Math.sin(radians);

  const lp = l + 0.3963377774 * a + 0.2158037573 * b;
  const mp = l - 0.1055613458 * a - 0.0638541728 * b;
  const sp = l - 0.0894841775 * a - 1.291485548 * b;

  const L = lp * lp * lp;
  const M = mp * mp * mp;
  const S = sp * sp * sp;

  return [
    4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S,
    -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S,
    -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S,
  ];
}

function inGamut(linear: readonly number[]): boolean {
  return linear.every((value) => value >= -GAMUT_EPSILON && value <= 1 + GAMUT_EPSILON);
}

// Keeps lightness and hue and reduces chroma until the colour fits in sRGB.
export function oklchToRgb(colour: Oklch): Rgb {
  const direct = oklchToLinearSrgb(colour);
  if (inGamut(direct)) {
    return [encodeSrgb(direct[0]), encodeSrgb(direct[1]), encodeSrgb(direct[2])];
  }
  let low = 0;
  let high = colour.c;
  for (let i = 0; i < GAMUT_BISECTIONS; i++) {
    const mid = (low + high) / 2;
    const candidate = oklchToLinearSrgb({ l: colour.l, c: mid, h: colour.h });
    if (inGamut(candidate)) {
      low = mid;
    } else {
      high = mid;
    }
  }
  const mapped = oklchToLinearSrgb({ l: colour.l, c: low, h: colour.h });
  return [encodeSrgb(mapped[0]), encodeSrgb(mapped[1]), encodeSrgb(mapped[2])];
}

export function srgbToOklch(r: number, g: number, b: number): Oklch {
  const lr = decodeSrgb(r);
  const lg = decodeSrgb(g);
  const lb = decodeSrgb(b);

  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);

  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;

  const c = Math.hypot(a, bb);
  let h = (Math.atan2(bb, a) * 180) / Math.PI;
  if (h < 0) h += 360;
  return { l: L, c, h };
}

export function clampMeshLightness(colour: Oklch): Oklch {
  return { ...colour, l: clamp(colour.l, MESH_LIGHTNESS_RANGE.min, MESH_LIGHTNESS_RANGE.max) };
}

// Converts a colour to a CSS oklch() string. Values are rounded so the string stays short.
export function toCssOklch(colour: Oklch): string {
  return `oklch(${colour.l.toFixed(3)} ${colour.c.toFixed(3)} ${colour.h.toFixed(1)})`;
}

export function rgbToCss([r, g, b]: Rgb): string {
  const to8 = (value: number): number => Math.round(clamp(value, 0, 1) * 255);
  return `rgb(${to8(r)} ${to8(g)} ${to8(b)})`;
}
