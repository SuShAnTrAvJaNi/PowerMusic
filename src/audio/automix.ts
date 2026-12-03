// Pure DSP for transitions: crossfade timing, equal-power curves, the 24 dB/oct DJ high-pass
// bass swap, BPM estimation, and WSOLA time-stretching for tempo alignment. Nothing here touches
// the Web Audio API, so the functions run in the analysis worker and in Node tests.

export const CROSSFADE_MIN_SEC = 0;
export const CROSSFADE_MAX_SEC = 12;
export const AUTOMIX_MAX_STRETCH = 0.08;
export const BPM_MIN = 70;
export const BPM_MAX = 180;

// Butterworth section Q values for a 4th-order (24 dB/oct) high-pass made from two biquads.
export const HIGHPASS_24DB_Q = [0.5412, 1.3066] as const;
export const BASS_SWAP_START_HZ = 20;
export const BASS_SWAP_END_HZ = 200;

export function clampCrossfade(seconds: number): number {
  if (!Number.isFinite(seconds)) return 0;
  return Math.min(CROSSFADE_MAX_SEC, Math.max(CROSSFADE_MIN_SEC, seconds));
}

// Crossfade cannot exceed half of the shorter track, or the two fades would overlap badly.
export function effectiveCrossfade(requestedSec: number, outgoingSec: number, incomingSec: number): number {
  const limit = Math.min(outgoingSec, incomingSec) / 2;
  return Math.max(0, Math.min(clampCrossfade(requestedSec), limit));
}

// Equal-power curves: fadeIn² + fadeOut² = 1 at every point, so loudness stays constant.
export function equalPowerCurves(points: number): { fadeIn: Float32Array; fadeOut: Float32Array } {
  const count = Math.max(2, Math.floor(points));
  const fadeIn = new Float32Array(count);
  const fadeOut = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const angle = (Math.PI / 2) * (i / (count - 1));
    fadeIn[i] = Math.sin(angle);
    fadeOut[i] = Math.cos(angle);
  }
  return { fadeIn, fadeOut };
}

// Cutoff for the bass swap at progress 0..1. It moves exponentially from 20 Hz to 200 Hz.
export function bassSwapCutoffHz(progress: number): number {
  const t = Math.min(1, Math.max(0, progress));
  return BASS_SWAP_START_HZ * (BASS_SWAP_END_HZ / BASS_SWAP_START_HZ) ** t;
}

// Tempo factor for AutoMix. Output duration = input duration * factor, so the incoming track
// plays at the outgoing track's tempo. Returns 1 when either BPM is unknown or the change would
// exceed the allowed stretch.
export function automixFactor(currentBpm: number | null, incomingBpm: number | null): number {
  if (!currentBpm || !incomingBpm || currentBpm <= 0 || incomingBpm <= 0) return 1;
  const factor = incomingBpm / currentBpm;
  if (Math.abs(factor - 1) > AUTOMIX_MAX_STRETCH) return 1;
  return factor;
}

// Estimates tempo from an onset envelope (energy flux) and its autocorrelation. Returns null for
// audio too short or too flat to estimate.
export function estimateBpm(mono: Float32Array, sampleRate: number): number | null {
  const hop = Math.max(1, Math.round(sampleRate / 200));
  const window = hop * 2;
  const frames = Math.floor((mono.length - window) / hop);
  if (frames < 64) return null;

  const energy = new Float64Array(frames);
  for (let f = 0; f < frames; f++) {
    const start = f * hop;
    let sum = 0;
    for (let i = 0; i < window; i++) {
      const value = mono[start + i] ?? 0;
      sum += value * value;
    }
    energy[f] = sum / window;
  }

  const flux = new Float64Array(frames);
  for (let f = 1; f < frames; f++) {
    flux[f] = Math.max(0, (energy[f] ?? 0) - (energy[f - 1] ?? 0));
  }
  const mean = flux.reduce((total, value) => total + value, 0) / frames;
  if (mean === 0) return null;
  for (let f = 0; f < frames; f++) flux[f] = (flux[f] ?? 0) - mean;

  const framesPerSecond = sampleRate / hop;
  const minLag = Math.max(1, Math.floor((60 / BPM_MAX) * framesPerSecond));
  const maxLag = Math.min(frames - 1, Math.ceil((60 / BPM_MIN) * framesPerSecond));
  if (maxLag <= minLag) return null;

  let bestLag = -1;
  let bestScore = -Infinity;
  for (let lag = minLag; lag <= maxLag; lag++) {
    let score = 0;
    for (let f = 0; f + lag < frames; f++) {
      score += (flux[f] ?? 0) * (flux[f + lag] ?? 0);
    }
    score /= frames - lag;
    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }
  if (bestLag <= 0 || bestScore <= 0) return null;
  return (60 * framesPerSecond) / bestLag;
}

const WSOLA_FRAME = 512;
const WSOLA_HOP = 128;
const WSOLA_SEARCH = 32;
const WSOLA_COARSE_STEP = 2;

// Time-stretches every channel by `factor` (output length / input length) without changing pitch.
// WSOLA picks each grain near its nominal position, where it best continues the previous grain,
// so the overlap-add has no phase jumps.
export function wsolaStretch(channels: readonly Float32Array[], factor: number): Float32Array[] {
  const length = channels[0]?.length ?? 0;
  if (channels.length === 0) return [];
  if (length < WSOLA_FRAME * 2 || Math.abs(factor - 1) < 1e-3 || !Number.isFinite(factor) || factor <= 0) {
    return channels.map((channel) => Float32Array.from(channel));
  }

  const outLength = Math.round(length * factor);
  const outputs = channels.map(() => new Float32Array(outLength + WSOLA_FRAME));
  const weightSum = new Float32Array(outLength + WSOLA_FRAME);
  const window = new Float32Array(WSOLA_FRAME);
  for (let i = 0; i < WSOLA_FRAME; i++) {
    window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / WSOLA_FRAME);
  }

  // Mono reference for the similarity search.
  const mono = new Float32Array(length);
  for (const channel of channels) {
    for (let i = 0; i < length; i++) mono[i] = (mono[i] ?? 0) + (channel[i] ?? 0) / channels.length;
  }

  const maxStart = length - WSOLA_FRAME;
  let previous = 0;
  for (let frame = 0; frame * WSOLA_HOP < outLength; frame++) {
    const outStart = frame * WSOLA_HOP;
    let chosen: number;
    if (frame === 0) {
      chosen = 0;
    } else {
      const nominal = Math.round((frame * WSOLA_HOP) / factor);
      const template = previous + WSOLA_HOP;
      chosen = Math.min(maxStart, Math.max(0, nominal));
      let bestScore = -Infinity;
      let best = chosen;
      const low = Math.max(0, nominal - WSOLA_SEARCH);
      const high = Math.min(maxStart, nominal + WSOLA_SEARCH);
      for (let candidate = low; candidate <= high; candidate += WSOLA_COARSE_STEP) {
        const score = similarity(mono, candidate, template, maxStart);
        if (score > bestScore) {
          bestScore = score;
          best = candidate;
        }
      }
      // Refine around the coarse winner at full resolution.
      const coarse = best;
      for (let candidate = Math.max(low, coarse - WSOLA_COARSE_STEP); candidate <= Math.min(high, coarse + WSOLA_COARSE_STEP); candidate++) {
        const score = similarity(mono, candidate, template, maxStart);
        if (score > bestScore) {
          bestScore = score;
          best = candidate;
        }
      }
      chosen = best;
    }

    channels.forEach((channel, index) => {
      const out = outputs[index];
      if (!out) return;
      for (let i = 0; i < WSOLA_FRAME; i++) {
        const weight = window[i] ?? 0;
        out[outStart + i] = (out[outStart + i] ?? 0) + weight * (channel[chosen + i] ?? 0);
      }
    });
    for (let i = 0; i < WSOLA_FRAME; i++) {
      weightSum[outStart + i] = (weightSum[outStart + i] ?? 0) + (window[i] ?? 0);
    }
    previous = chosen;
  }

  return outputs.map((out) => {
    const result = new Float32Array(outLength);
    for (let i = 0; i < outLength; i++) {
      const weight = weightSum[i] ?? 0;
      result[i] = weight > 1e-6 ? (out[i] ?? 0) / weight : 0;
    }
    return result;
  });
}

// Normalised cross-correlation between a candidate grain and the natural continuation.
function similarity(mono: Float32Array, candidate: number, template: number, maxStart: number): number {
  const t = Math.min(template, maxStart);
  let dot = 0;
  let energyA = 0;
  let energyB = 0;
  for (let i = 0; i < WSOLA_FRAME; i++) {
    const a = mono[candidate + i] ?? 0;
    const b = mono[t + i] ?? 0;
    dot += a * b;
    energyA += a * a;
    energyB += b * b;
  }
  const denominator = Math.sqrt(energyA * energyB);
  return denominator > 0 ? dot / denominator : 0;
}

// Crossfade start: the outgoing track's remaining time minus the fade. Gapless (0) starts at the end.
export function transitionStartSec(outgoingDurationSec: number, crossfadeSec: number): number {
  return Math.max(0, outgoingDurationSec - Math.max(0, crossfadeSec));
}
