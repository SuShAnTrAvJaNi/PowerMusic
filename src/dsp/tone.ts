import { clamp } from './bands';

// Smooth Tone Gains: boosts are progressively reduced as master volume approaches 100%.
// Below the knee the scale is 1. Above it, the boost scale eases (smoothstep) down to the floor.
// Cuts are never scaled.
export const SMOOTH_TONE_KNEE = 0.6;
export const SMOOTH_TONE_FLOOR = 0.25;

export function smoothToneScale(volume: number): number {
  const v = clamp(volume, 0, 1);
  if (v <= SMOOTH_TONE_KNEE) return 1;
  const t = (v - SMOOTH_TONE_KNEE) / (1 - SMOOTH_TONE_KNEE);
  const eased = t * t * (3 - 2 * t);
  return 1 - (1 - SMOOTH_TONE_FLOOR) * eased;
}

export function effectiveToneGainDb(gainDb: number, volume: number, smooth: boolean): number {
  if (!smooth || gainDb <= 0) return gainDb;
  return gainDb * smoothToneScale(volume);
}
