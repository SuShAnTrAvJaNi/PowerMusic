// Pure, allocation-free DSP chain. The AudioWorklet wrapper (dsp-processor.ts) feeds it one
// stereo sample at a time. Nothing here touches AudioWorklet globals, so it runs under Node tests.
//
// Order of operations:
//   1. Input gain: preamp + Sound Check + master volume
//   2. Sing vocal attenuator (stem subtraction, or M/S center-formant fallback)
//   3. Parametric EQ (up to 64 bands, per-band L/R/L+R routing)
//   4. Bass and treble shelves with Smooth Tone Gains
//   5. Sound Enhancer (side widening + air shelf)
//   6. L/R balance
//   7. Parametric compressor (optional crossover sidechain)
//   8. Stereo-linked peak limiter (constant 5 ms lookahead latency)

import { Biquad, designBiquad } from '../dsp/biquad';
import { MAX_BANDS } from '../dsp/bands';
import { FeedForwardCompressor } from '../dsp/compressor';
import { StereoLimiter } from '../dsp/limiter';
import { effectiveToneGainDb } from '../dsp/tone';
import { type ChainState, defaultChainState } from './state';

export const LIMITER_LOOKAHEAD_MS = 5;
export const LIMITER_HOLD_MS = 150;
export const INCREASED_ACCURACY_BELOW_HZ = 100;

export const SING_LOW_HZ = 180;
export const SING_HIGH_HZ = 4800;
export const ENHANCER_SIDE_HIGHPASS_HZ = 250;
export const ENHANCER_WIDTH = 0.5;
export const ENHANCER_AIR_HZ = 10000;
export const ENHANCER_AIR_DB = 3;
export const SHELF_Q = 0.71;

const ROUTE_STEREO = 0;
const ROUTE_LEFT = 1;
const ROUTE_RIGHT = 2;
const DB_TO_LINEAR_DIVISOR = 20;

interface StereoBiquad {
  left: Biquad;
  right: Biquad;
}

function stereoBiquad(): StereoBiquad {
  return { left: new Biquad('df1'), right: new Biquad('df1') };
}

export class DspChain {
  outL = 0;
  outR = 0;

  private readonly sampleRate: number;
  private state: ChainState = defaultChainState();

  private inputGain = 1;

  private singAmount = 0;
  private singStem = false;
  private readonly vocalHighpass = new Biquad('df1');
  private readonly vocalLowpass = new Biquad('df1');

  private eqOn = true;
  private bandCount = 0;
  private readonly bandFilters: StereoBiquad[] = Array.from({ length: MAX_BANDS }, () => stereoBiquad());
  private readonly bandRoute = new Uint8Array(MAX_BANDS);

  private readonly bass = stereoBiquad();
  private readonly treble = stereoBiquad();
  private bassOn = false;
  private trebleOn = false;

  private enhancerOn = false;
  private readonly sideHighpass = new Biquad('df1');
  private readonly air = stereoBiquad();
  private balanceLeft = 1;
  private balanceRight = 1;

  private readonly compressor: FeedForwardCompressor;
  private compressorOn = false;
  private sidechainOn = false;
  private readonly sidechain = stereoBiquad();

  private readonly limiter: StereoLimiter;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.compressor = new FeedForwardCompressor(sampleRate);
    this.limiter = new StereoLimiter(sampleRate, {
      lookaheadMs: LIMITER_LOOKAHEAD_MS,
      holdMs: LIMITER_HOLD_MS,
      releaseMs: defaultChainState().limiter.releaseMs,
    });

    this.vocalHighpass.setCoefficients(designBiquad('highpass', SING_LOW_HZ, 0, SHELF_Q, sampleRate));
    this.vocalLowpass.setCoefficients(designBiquad('lowpass', SING_HIGH_HZ, 0, SHELF_Q, sampleRate));
    this.sideHighpass.setCoefficients(designBiquad('highpass', ENHANCER_SIDE_HIGHPASS_HZ, 0, SHELF_Q, sampleRate));
    const air = designBiquad('highshelf', ENHANCER_AIR_HZ, ENHANCER_AIR_DB, SHELF_Q, sampleRate);
    this.air.left.setCoefficients(air);
    this.air.right.setCoefficients(air);

    this.setState(this.state);
  }

  get latencySamples(): number {
    return this.limiter.latencySamples;
  }

  get limiterGrDb(): number {
    return this.limiter.grDb;
  }

  get limiterHold(): boolean {
    return this.limiter.holdActive;
  }

  setState(next: ChainState): void {
    this.state = next;
    this.inputGain = this.computeInputGain();

    this.singAmount = next.sing.amount;
    this.singStem = next.sing.mode === 'stem';

    this.eqOn = next.eqEnabled;
    this.configureBands(next);
    this.updateTone();

    this.enhancerOn = next.enhancer.enabled;

    const balance = next.balance;
    this.balanceLeft = balance <= 0 ? 1 : 1 - balance;
    this.balanceRight = balance >= 0 ? 1 : 1 + balance;

    const comp = next.compressor;
    this.compressor.configure({
      thresholdDb: comp.thresholdDb,
      ratio: comp.ratio,
      attackMs: comp.attackMs,
      releaseMs: comp.releaseMs,
      makeupDb: comp.makeupDb,
    });
    this.compressorOn = comp.enabled;
    this.sidechainOn = comp.crossoverHz > 20;
    const sidechain = designBiquad('highpass', comp.crossoverHz, 0, SHELF_Q, this.sampleRate);
    this.sidechain.left.setCoefficients(sidechain);
    this.sidechain.right.setCoefficients(sidechain);

    this.limiter.setCeilingDb(next.limiter.ceilingDb);
    this.limiter.setEnabled(next.limiter.enabled);
    this.limiter.setReleaseMs(next.limiter.releaseMs);
  }

  setVolume(volume: number): void {
    this.state.volume = Math.min(1, Math.max(0, volume));
    this.inputGain = this.computeInputGain();
    this.updateTone();
  }

  process(inL: number, inR: number, stemL: number, stemR: number, hasStem: boolean): void {
    let l = inL * this.inputGain;
    let r = inR * this.inputGain;

    if (this.singAmount > 0) {
      if (this.singStem && hasStem) {
        l -= this.singAmount * this.inputGain * stemL;
        r -= this.singAmount * this.inputGain * stemR;
      } else {
        const mid = (l + r) * 0.5;
        const side = (l - r) * 0.5;
        const vocal = this.vocalLowpass.process(this.vocalHighpass.process(mid));
        const midOut = mid - this.singAmount * vocal;
        l = midOut + side;
        r = midOut - side;
      }
    }

    if (this.eqOn) {
      for (let i = 0; i < this.bandCount; i++) {
        const filter = this.bandFilters[i]!;
        const route = this.bandRoute[i]!;
        if (route !== ROUTE_RIGHT) l = filter.left.process(l);
        if (route !== ROUTE_LEFT) r = filter.right.process(r);
      }
    }

    if (this.bassOn) {
      l = this.bass.left.process(l);
      r = this.bass.right.process(r);
    }
    if (this.trebleOn) {
      l = this.treble.left.process(l);
      r = this.treble.right.process(r);
    }

    if (this.enhancerOn) {
      const mid = (l + r) * 0.5;
      const side = (l - r) * 0.5;
      const widened = side + ENHANCER_WIDTH * this.sideHighpass.process(side);
      l = this.air.left.process(mid + widened);
      r = this.air.right.process(mid - widened);
    }

    l *= this.balanceLeft;
    r *= this.balanceRight;

    if (this.compressorOn) {
      let detectL = l;
      let detectR = r;
      if (this.sidechainOn) {
        detectL = this.sidechain.left.process(l);
        detectR = this.sidechain.right.process(r);
      }
      const level = Math.max(Math.abs(detectL), Math.abs(detectR));
      const gain = this.compressor.process(level);
      l *= gain;
      r *= gain;
    }

    this.limiter.process(l, r);
    this.outL = this.limiter.outL;
    this.outR = this.limiter.outR;
  }

  private computeInputGain(): number {
    const trimDb = this.state.preampDb + this.state.soundCheckDb;
    return 10 ** (trimDb / DB_TO_LINEAR_DIVISOR) * this.state.volume;
  }

  private configureBands(next: ChainState): void {
    const active = next.bands.filter((band) => band.enabled).slice(0, MAX_BANDS);
    this.bandCount = active.length;
    for (let i = 0; i < active.length; i++) {
      const band = active[i]!;
      const structure = next.increasedAccuracy && band.frequencyHz < INCREASED_ACCURACY_BELOW_HZ ? 'tdf2' : 'df1';
      const coefficients = designBiquad(band.type, band.frequencyHz, band.gainDb, band.q, this.sampleRate);
      const filter = this.bandFilters[i]!;
      filter.left.setStructure(structure);
      filter.right.setStructure(structure);
      filter.left.setCoefficients(coefficients);
      filter.right.setCoefficients(coefficients);
      this.bandRoute[i] = band.routing === 'left' ? ROUTE_LEFT : band.routing === 'right' ? ROUTE_RIGHT : ROUTE_STEREO;
    }
  }

  // Shelves are rebuilt when the state or master volume changes. Boosts are scaled down by
  // Smooth Tone Gains at high volume, and cuts are left unchanged.
  private updateTone(): void {
    const tone = this.state.tone;
    const volume = this.state.volume;

    const bassDb = effectiveToneGainDb(tone.bass.gainDb, volume, tone.smoothGains);
    this.bassOn = Math.abs(bassDb) > 1e-9;
    const bassCoefficients = designBiquad('lowshelf', tone.bass.frequencyHz, bassDb, tone.bass.q, this.sampleRate);
    this.bass.left.setCoefficients(bassCoefficients);
    this.bass.right.setCoefficients(bassCoefficients);

    const trebleDb = effectiveToneGainDb(tone.treble.gainDb, volume, tone.smoothGains);
    this.trebleOn = Math.abs(trebleDb) > 1e-9;
    const trebleCoefficients = designBiquad('highshelf', tone.treble.frequencyHz, trebleDb, tone.treble.q, this.sampleRate);
    this.treble.left.setCoefficients(trebleCoefficients);
    this.treble.right.setCoefficients(trebleCoefficients);
  }
}
