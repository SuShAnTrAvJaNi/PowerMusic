// BS.1770-style loudness measurement used by Sound Check.
//
// K-weighting is two RBJ-designed biquads (high shelf + RLB high-pass) at the BS.1770 corner
// frequencies. These coefficients are RBJ-equivalent and are NOT verified against the ITU
// reference test vectors. Integrated loudness uses 400 ms blocks with 75% overlap, the
// absolute gate at -70 LUFS, and the relative gate 10 LU below the ungated mean.
// True peak uses 4x windowed-sinc oversampling.
import { Biquad, designBiquad } from '../dsp/biquad';

export const BLOCK_SECONDS = 0.4;
export const HOP_SECONDS = 0.1;
export const ABSOLUTE_GATE_LUFS = -70;
export const RELATIVE_GATE_LU = -10;
const LOUDNESS_OFFSET_DB = -0.691;
const TRUE_PEAK_PHASES = 4;
const SINC_HALF_TAPS = 12;

export function kWeightChannel(samples: Float32Array, sampleRate: number): Float64Array {
  const shelf = new Biquad('df1');
  shelf.setCoefficients(designBiquad('highshelf', 1681.974450955533, 3.999843853973347, 0.7071752369554196, sampleRate));
  const highpass = new Biquad('df1');
  highpass.setCoefficients(designBiquad('highpass', 38.13547087602444, 0, 0.5003270373238773, sampleRate));

  const out = new Float64Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    out[i] = highpass.process(shelf.process(samples[i] ?? 0));
  }
  return out;
}

function loudnessOfMeanSquare(meanSquare: number): number {
  return LOUDNESS_OFFSET_DB + 10 * Math.log10(meanSquare);
}

// Integrated loudness in LUFS. Channels are summed with unity weights.
export function integratedLoudnessLufs(channels: readonly Float32Array[], sampleRate: number): number {
  if (channels.length === 0) return -Infinity;
  const weighted = channels.map((channel) => kWeightChannel(channel, sampleRate));
  const frames = Math.min(...weighted.map((channel) => channel.length));
  const blockFrames = Math.round(BLOCK_SECONDS * sampleRate);
  const hopFrames = Math.round(HOP_SECONDS * sampleRate);
  if (frames < blockFrames) return -Infinity;

  const blockLoudness: number[] = [];
  for (let start = 0; start + blockFrames <= frames; start += hopFrames) {
    let sum = 0;
    for (const channel of weighted) {
      let square = 0;
      for (let i = start; i < start + blockFrames; i++) {
        const value = channel[i] ?? 0;
        square += value * value;
      }
      sum += square / blockFrames;
    }
    blockLoudness.push(loudnessOfMeanSquare(sum));
  }

  const aboveAbsolute = blockLoudness.filter((value) => value > ABSOLUTE_GATE_LUFS);
  if (aboveAbsolute.length === 0) return -Infinity;

  const meanPower = (values: number[]): number =>
    values.reduce((total, value) => total + 10 ** ((value - LOUDNESS_OFFSET_DB) / 10), 0) / values.length;
  const relativeGate = loudnessOfMeanSquare(meanPower(aboveAbsolute)) + RELATIVE_GATE_LU;
  const gated = aboveAbsolute.filter((value) => value > relativeGate);
  if (gated.length === 0) return -Infinity;
  return loudnessOfMeanSquare(meanPower(gated));
}

// Windowed-sinc (Blackman) interpolation at fractional offset `phase` (0..1) between samples.
function interpolate(samples: Float32Array, index: number, phase: number): number {
  let sum = 0;
  for (let k = -SINC_HALF_TAPS + 1; k <= SINC_HALF_TAPS; k++) {
    const sample = samples[index + k] ?? 0;
    const x = k - phase;
    const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
    const position = (x + SINC_HALF_TAPS) / (2 * SINC_HALF_TAPS);
    const window = 0.42 - 0.5 * Math.cos(2 * Math.PI * position) + 0.08 * Math.cos(4 * Math.PI * position);
    sum += sample * sinc * window;
  }
  return sum;
}

// Maximum absolute value across the signal, including inter-sample peaks, in dBFS.
export function truePeakDbfs(channels: readonly Float32Array[]): number {
  let peak = 0;
  for (const channel of channels) {
    for (let i = 0; i < channel.length; i++) {
      peak = Math.max(peak, Math.abs(channel[i] ?? 0));
    }
    for (let i = 0; i < channel.length - 1; i++) {
      for (let phase = 1; phase < TRUE_PEAK_PHASES; phase++) {
        peak = Math.max(peak, Math.abs(interpolate(channel, i, phase / TRUE_PEAK_PHASES)));
      }
    }
  }
  return peak === 0 ? -Infinity : 20 * Math.log10(peak);
}
