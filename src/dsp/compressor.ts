// Feed-forward compressor with a peak envelope follower. The worklet supplies a linked detector
// level so both channels receive identical gain.

export interface CompressorConfig {
  thresholdDb: number;
  ratio: number;
  attackMs: number;
  releaseMs: number;
  makeupDb: number;
}

function smoothingCoefficient(ms: number, sampleRate: number): number {
  return Math.exp(-1 / (Math.max(ms, 0.01) * 0.001 * sampleRate));
}

export class FeedForwardCompressor {
  private readonly sampleRate: number;
  private config: CompressorConfig = { thresholdDb: -20, ratio: 2, attackMs: 10, releaseMs: 120, makeupDb: 0 };
  private attackCoefficient = 0;
  private releaseCoefficient = 0;
  private envelope = 0;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.configure(this.config);
  }

  configure(config: CompressorConfig): void {
    this.config = config;
    this.attackCoefficient = smoothingCoefficient(config.attackMs, this.sampleRate);
    this.releaseCoefficient = smoothingCoefficient(config.releaseMs, this.sampleRate);
  }

  reset(): void {
    this.envelope = 0;
  }

  // Returns the linear gain (reduction plus makeup) for one detector sample.
  process(level: number): number {
    const magnitude = Math.abs(level);
    const coefficient = magnitude > this.envelope ? this.attackCoefficient : this.releaseCoefficient;
    this.envelope = coefficient * this.envelope + (1 - coefficient) * magnitude;
    const levelDb = 20 * Math.log10(this.envelope + 1e-12);
    const overDb = levelDb - this.config.thresholdDb;
    const reductionDb = overDb > 0 ? overDb * (1 - 1 / this.config.ratio) : 0;
    return 10 ** ((this.config.makeupDb - reductionDb) / 20);
  }
}
