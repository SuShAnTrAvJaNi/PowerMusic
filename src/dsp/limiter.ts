// Stereo-linked brick-wall peak limiter with lookahead.
//
// The limiter delays audio by `latencySamples` and computes gain from the peaks it can see in
// that window, so gain reduction is applied before each peak reaches the output. The
// latency is constant whether or not the limiter is enabled. Gain reduction is held for at
// least `holdMs` so the UI can show a LIMIT indicator that does not flicker.

export interface StereoLimiterOptions {
  lookaheadMs: number;
  holdMs: number;
  releaseMs: number;
}

const MIN_CEILING_LINEAR = 1e-6;

export class StereoLimiter {
  readonly latencySamples: number;
  outL = 0;
  outR = 0;
  grDb = 0;

  private readonly sampleRate: number;
  private readonly capacity: number;
  private readonly delayLeft: Float64Array;
  private readonly delayRight: Float64Array;
  private readonly dequeIndex: Float64Array;
  private readonly dequeValue: Float64Array;
  private readonly holdSamples: number;
  private head = 0;
  private tail = 0;
  private time = 0;
  private gain = 1;
  private ceiling = 1;
  private releaseCoefficient = 0;
  private enabled = true;
  private holdRemaining = 0;

  constructor(sampleRate: number, options: StereoLimiterOptions) {
    this.sampleRate = sampleRate;
    this.latencySamples = Math.max(1, Math.round((sampleRate * options.lookaheadMs) / 1000));
    let capacity = 1;
    while (capacity < this.latencySamples + 2) capacity <<= 1;
    this.capacity = capacity;
    this.delayLeft = new Float64Array(capacity);
    this.delayRight = new Float64Array(capacity);
    this.dequeIndex = new Float64Array(capacity);
    this.dequeValue = new Float64Array(capacity);
    this.holdSamples = Math.round((sampleRate * options.holdMs) / 1000);
    this.setReleaseMs(options.releaseMs);
  }

  get holdActive(): boolean {
    return this.holdRemaining > 0;
  }

  setCeilingDb(ceilingDb: number): void {
    this.ceiling = Math.max(MIN_CEILING_LINEAR, 10 ** (ceilingDb / 20));
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  setReleaseMs(releaseMs: number): void {
    const samples = Math.max(1, (releaseMs * this.sampleRate) / 1000);
    this.releaseCoefficient = 1 - Math.exp(-1 / samples);
  }

  process(inputLeft: number, inputRight: number): void {
    const cap = this.capacity;
    const now = this.time;
    this.delayLeft[now % cap] = inputLeft;
    this.delayRight[now % cap] = inputRight;

    // Required gain for this sample, pushed onto a monotonic deque so the window minimum is O(1).
    const peak = Math.max(Math.abs(inputLeft), Math.abs(inputRight));
    const required = this.enabled && peak > this.ceiling ? this.ceiling / peak : 1;
    while (this.tail > this.head && this.dequeValue[(this.tail - 1) % cap]! >= required) {
      this.tail--;
    }
    this.dequeIndex[this.tail % cap] = now;
    this.dequeValue[this.tail % cap] = required;
    this.tail++;

    if (now >= this.latencySamples) {
      const out = now - this.latencySamples;
      while (this.dequeIndex[this.head % cap]! < out) this.head++;
      const target = this.dequeValue[this.head % cap]!;
      if (target < this.gain) {
        this.gain = target; // instant attack: the lookahead guarantees the peak is covered
      } else {
        this.gain += (target - this.gain) * this.releaseCoefficient;
      }
      const slot = out % cap;
      this.outL = this.delayLeft[slot]! * this.gain;
      this.outR = this.delayRight[slot]! * this.gain;
    } else {
      this.outL = 0;
      this.outR = 0;
    }

    this.grDb = this.gain < 1 ? -20 * Math.log10(this.gain) : 0;
    if (this.grDb > 0.05) {
      this.holdRemaining = this.holdSamples;
    } else if (this.holdRemaining > 0) {
      this.holdRemaining--;
    }
    this.time++;
  }
}
