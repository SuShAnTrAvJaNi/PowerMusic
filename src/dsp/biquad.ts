// Biquad coefficient design (RBJ Audio EQ Cookbook) and sample-by-sample runtime.
// Coefficients are computed and stored as IEEE 754 double precision. Filter state is also double.
// Web Audio buffers are Float32, so the worklet output is still rounded to 32-bit float.

export type FilterType = 'peaking' | 'lowshelf' | 'highshelf' | 'lowpass' | 'highpass' | 'bandpass';

export type BiquadStructure = 'df1' | 'tdf2';

export interface BiquadCoefficients {
  readonly b0: number;
  readonly b1: number;
  readonly b2: number;
  readonly a1: number;
  readonly a2: number;
}

const TWO_PI = 2 * Math.PI;
const DENORMAL_FLOOR = 1e-30;

// Frequencies at or above Nyquist are clamped just below it so the design stays stable.
function clampFrequency(frequencyHz: number, sampleRate: number): number {
  return Math.min(Math.max(frequencyHz, 1), sampleRate * 0.49);
}

export function designBiquad(
  type: FilterType,
  frequencyHz: number,
  gainDb: number,
  q: number,
  sampleRate: number,
): BiquadCoefficients {
  const f = clampFrequency(frequencyHz, sampleRate);
  const w0 = (TWO_PI * f) / sampleRate;
  const cosW = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);

  let b0: number;
  let b1: number;
  let b2: number;
  let a0: number;
  let a1: number;
  let a2: number;

  switch (type) {
    case 'peaking': {
      const A = 10 ** (gainDb / 40);
      b0 = 1 + alpha * A;
      b1 = -2 * cosW;
      b2 = 1 - alpha * A;
      a0 = 1 + alpha / A;
      a1 = -2 * cosW;
      a2 = 1 - alpha / A;
      break;
    }
    case 'lowshelf': {
      const A = 10 ** (gainDb / 40);
      const beta = 2 * Math.sqrt(A) * alpha;
      b0 = A * (A + 1 - (A - 1) * cosW + beta);
      b1 = 2 * A * (A - 1 - (A + 1) * cosW);
      b2 = A * (A + 1 - (A - 1) * cosW - beta);
      a0 = A + 1 + (A - 1) * cosW + beta;
      a1 = -2 * (A - 1 + (A + 1) * cosW);
      a2 = A + 1 + (A - 1) * cosW - beta;
      break;
    }
    case 'highshelf': {
      const A = 10 ** (gainDb / 40);
      const beta = 2 * Math.sqrt(A) * alpha;
      b0 = A * (A + 1 + (A - 1) * cosW + beta);
      b1 = -2 * A * (A - 1 + (A + 1) * cosW);
      b2 = A * (A + 1 + (A - 1) * cosW - beta);
      a0 = A + 1 - (A - 1) * cosW + beta;
      a1 = 2 * (A - 1 - (A + 1) * cosW);
      a2 = A + 1 - (A - 1) * cosW - beta;
      break;
    }
    case 'lowpass': {
      // Unity DC gain: the passband multiplier is exactly 1.0.
      b0 = (1 - cosW) / 2;
      b1 = 1 - cosW;
      b2 = (1 - cosW) / 2;
      a0 = 1 + alpha;
      a1 = -2 * cosW;
      a2 = 1 - alpha;
      break;
    }
    case 'highpass': {
      b0 = (1 + cosW) / 2;
      b1 = -(1 + cosW);
      b2 = (1 + cosW) / 2;
      a0 = 1 + alpha;
      a1 = -2 * cosW;
      a2 = 1 - alpha;
      break;
    }
    case 'bandpass': {
      // Constant 0 dB peak gain.
      b0 = alpha;
      b1 = 0;
      b2 = -alpha;
      a0 = 1 + alpha;
      a1 = -2 * cosW;
      a2 = 1 - alpha;
      break;
    }
  }

  const inverse = 1 / a0;
  return {
    b0: b0 * inverse,
    b1: b1 * inverse,
    b2: b2 * inverse,
    a1: a1 * inverse,
    a2: a2 * inverse,
  };
}

// Magnitude response |H(e^jw)| in dB at one frequency, evaluated directly from the coefficients.
export function biquadMagnitudeDb(coefficients: BiquadCoefficients, frequencyHz: number, sampleRate: number): number {
  const w = (TWO_PI * frequencyHz) / sampleRate;
  const cos1 = Math.cos(w);
  const sin1 = Math.sin(w);
  const cos2 = Math.cos(2 * w);
  const sin2 = Math.sin(2 * w);
  const { b0, b1, b2, a1, a2 } = coefficients;

  const numeratorReal = b0 + b1 * cos1 + b2 * cos2;
  const numeratorImag = -(b1 * sin1 + b2 * sin2);
  const denominatorReal = 1 + a1 * cos1 + a2 * cos2;
  const denominatorImag = -(a1 * sin1 + a2 * sin2);

  const numeratorPower = numeratorReal * numeratorReal + numeratorImag * numeratorImag;
  const denominatorPower = denominatorReal * denominatorReal + denominatorImag * denominatorImag;
  return 10 * Math.log10(numeratorPower / denominatorPower);
}

// One second-order section. 'df1' is direct form I; 'tdf2' is transposed direct form II,
// used for low-frequency bands in Increased Accuracy mode.
export class Biquad {
  private b0 = 1;
  private b1 = 0;
  private b2 = 0;
  private a1 = 0;
  private a2 = 0;
  private x1 = 0;
  private x2 = 0;
  private y1 = 0;
  private y2 = 0;
  private z1 = 0;
  private z2 = 0;
  private structure: BiquadStructure;

  constructor(structure: BiquadStructure = 'df1') {
    this.structure = structure;
  }

  setCoefficients(coefficients: BiquadCoefficients): void {
    this.b0 = coefficients.b0;
    this.b1 = coefficients.b1;
    this.b2 = coefficients.b2;
    this.a1 = coefficients.a1;
    this.a2 = coefficients.a2;
  }

  setStructure(structure: BiquadStructure): void {
    if (structure !== this.structure) {
      this.structure = structure;
      this.reset();
    }
  }

  reset(): void {
    this.x1 = 0;
    this.x2 = 0;
    this.y1 = 0;
    this.y2 = 0;
    this.z1 = 0;
    this.z2 = 0;
  }

  process(input: number): number {
    if (this.structure === 'df1') {
      let output = this.b0 * input + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
      if (Math.abs(output) < DENORMAL_FLOOR) output = 0;
      this.x2 = this.x1;
      this.x1 = input;
      this.y2 = this.y1;
      this.y1 = output;
      return output;
    }
    let output = this.b0 * input + this.z1;
    if (Math.abs(output) < DENORMAL_FLOOR) output = 0;
    this.z1 = this.b1 * input - this.a1 * output + this.z2;
    this.z2 = this.b2 * input - this.a2 * output;
    return output;
  }
}
