import { describe, expect, it } from 'vitest';
import { DspChain } from '../../src/worklets/chain';
import { defaultChainState, type ChainState } from '../../src/worklets/state';
import { type BandSpec } from '../../src/dsp/bands';

const SR = 48000;

function band(partial: Partial<BandSpec>): BandSpec {
  return { enabled: true, type: 'peaking', frequencyHz: 1000, gainDb: 0, q: 1, routing: 'stereo', ...partial };
}

function withState(patch: Partial<ChainState>): ChainState {
  return { ...defaultChainState(), ...patch };
}

function sine(frequencyHz: number, amplitude: number, seconds: number): Float32Array {
  const out = new Float32Array(Math.round(SR * seconds));
  for (let i = 0; i < out.length; i++) out[i] = amplitude * Math.sin((2 * Math.PI * frequencyHz * i) / SR);
  return out;
}

function rms(values: Float64Array | Float32Array, from: number, to: number): number {
  let sum = 0;
  for (let i = from; i < to; i++) sum += (values[i] ?? 0) ** 2;
  return Math.sqrt(sum / (to - from));
}

function peak(values: Float64Array | Float32Array, from: number, to: number): number {
  let max = 0;
  for (let i = from; i < to; i++) max = Math.max(max, Math.abs(values[i] ?? 0));
  return max;
}

interface Run {
  l: Float64Array;
  r: Float64Array;
}

function run(chain: DspChain, inputL: Float32Array, inputR: Float32Array, stemL?: Float32Array): Run {
  const l = new Float64Array(inputL.length);
  const r = new Float64Array(inputR.length);
  for (let i = 0; i < inputL.length; i++) {
    chain.process(inputL[i] ?? 0, inputR[i] ?? 0, stemL?.[i] ?? 0, stemL?.[i] ?? 0, stemL !== undefined);
    l[i] = chain.outL;
    r[i] = chain.outR;
  }
  return { l, r };
}

function makeChain(state: ChainState): DspChain {
  const chain = new DspChain(SR);
  chain.setState(state);
  return chain;
}

describe('DspChain signal path', () => {
  it('reports a constant 5 ms lookahead latency at 48 kHz', () => {
    expect(new DspChain(SR).latencySamples).toBe(240);
    expect(new DspChain(44100).latencySamples).toBe(221);
  });

  it('passes an unprocessed signal through, delayed by the latency only', () => {
    const chain = makeChain(defaultChainState());
    const input = new Float32Array(1000);
    input[0] = 0.5;
    const { l } = run(chain, input, input);
    expect(l[239]).toBe(0);
    expect(l[240]).toBeCloseTo(0.5, 6);
  });

  it('applies preamp in dB and master volume linearly', () => {
    const chain = makeChain(withState({ preampDb: -6, volume: 0.5 }));
    const input = new Float32Array(1000);
    input[0] = 1;
    const { l } = run(chain, input, input);
    expect(l[240]).toBeCloseTo(10 ** (-6 / 20) * 0.5, 4);
  });

  it('boosts a 1 kHz peaking band by its gain', () => {
    const chain = makeChain(withState({ bands: [band({ gainDb: 6, q: 1 })] }));
    const input = sine(1000, 0.1, 0.6);
    const { l } = run(chain, input, input);
    const gainDb = 20 * Math.log10(rms(l, 20000, 28000) / rms(input, 20000, 28000));
    expect(gainDb).toBeCloseTo(6, 0);
  });

  it('routes a band to the left channel only', () => {
    const chain = makeChain(withState({ bands: [band({ gainDb: 6, routing: 'left' })] }));
    const input = sine(1000, 0.1, 0.6);
    const { l, r } = run(chain, input, input);
    const leftDb = 20 * Math.log10(rms(l, 20000, 28000) / rms(input, 20000, 28000));
    const rightDb = 20 * Math.log10(rms(r, 20000, 28000) / rms(input, 20000, 28000));
    expect(leftDb).toBeCloseTo(6, 0);
    expect(rightDb).toBeCloseTo(0, 1);
  });

  it('silences the right channel at full right-to-left balance', () => {
    const chain = makeChain(withState({ balance: -1 }));
    const input = sine(440, 0.3, 0.2);
    const { l, r } = run(chain, input, input);
    expect(peak(r, 1000, input.length)).toBe(0);
    expect(peak(l, 1000, input.length)).toBeGreaterThan(0.2);
  });

  it('subtracts the vocal centre band in spectral Sing mode', () => {
    const chain = makeChain(withState({ sing: { amount: 1, mode: 'spectral' } }));
    const input = sine(1000, 0.3, 0.6);
    const { l } = run(chain, input, input);
    expect(rms(l, 20000, 28000) / rms(input, 20000, 28000)).toBeLessThan(0.05);
  });

  it('leaves content below the vocal band alone in spectral Sing mode', () => {
    const chain = makeChain(withState({ sing: { amount: 1, mode: 'spectral' } }));
    const input = sine(50, 0.3, 1.2);
    const { l } = run(chain, input, input);
    expect(rms(l, 40000, 56000) / rms(input, 40000, 56000)).toBeGreaterThan(0.9);
  });

  it('removes the vocal stem in stem Sing mode', () => {
    const chain = makeChain(withState({ sing: { amount: 1, mode: 'stem' } }));
    const mix = new Float32Array(400).fill(0.5);
    const stem = new Float32Array(400).fill(0.5);
    const { l } = run(chain, mix, mix, stem);
    expect(Math.abs(l[399] ?? 1)).toBeLessThan(1e-6);
  });

  it('widens a left-only signal so the right channel carries the side component', () => {
    const chain = makeChain(withState({ enhancer: { enabled: true } }));
    const input = sine(1000, 0.4, 0.6);
    const silent = new Float32Array(input.length);
    const { l, r } = run(chain, input, silent);
    const ratio = rms(r, 20000, 28000) / rms(l, 20000, 28000);
    expect(ratio).toBeGreaterThan(0.17);
    expect(ratio).toBeLessThan(0.3);
  });

  it('reduces level above the compressor threshold', () => {
    const chain = makeChain(
      withState({
        compressor: {
          enabled: true,
          thresholdDb: -20,
          ratio: 4,
          attackMs: 1,
          releaseMs: 50,
          makeupDb: 0,
          crossoverHz: 20,
        },
      }),
    );
    const input = sine(1000, 0.5, 0.6);
    const { l } = run(chain, input, input);
    const outPeak = peak(l, 14000, input.length);
    expect(outPeak).toBeLessThan(0.2);
    expect(outPeak).toBeGreaterThan(0.1);
  });

  it('limits peaks to the 0 dBFS ceiling after latency', () => {
    const chain = makeChain(defaultChainState());
    const input = sine(1000, 1.5, 0.5);
    const { l, r } = run(chain, input, input);
    expect(peak(l, 1000, input.length)).toBeLessThanOrEqual(1 + 1e-6);
    expect(peak(r, 1000, input.length)).toBeLessThanOrEqual(1 + 1e-6);
    expect(chain.limiterGrDb).toBeGreaterThanOrEqual(0);
  });

  it('keeps the LIMIT indicator active for at least 150 ms after gain reduction', () => {
    const chain = makeChain(defaultChainState());
    const burst = sine(1000, 1.5, 0.05);
    run(chain, burst, burst);
    expect(chain.limiterHold).toBe(true);

    // Feed silence for 100 ms. Gain recovers, but the hold window should still be running.
    const shortSilence = new Float32Array(Math.round(0.1 * SR));
    run(chain, shortSilence, shortSilence);
    expect(chain.limiterHold).toBe(true);

    // After a further second of silence the hold has expired.
    const longSilence = new Float32Array(SR);
    run(chain, longSilence, longSilence);
    expect(chain.limiterHold).toBe(false);
  });

  it('lets peaks above the ceiling pass when the limiter is disabled', () => {
    const chain = makeChain(withState({ limiter: { enabled: false, ceilingDb: 0, releaseMs: 60 } }));
    const input = sine(1000, 1.5, 0.3);
    const { l } = run(chain, input, input);
    expect(peak(l, 1000, input.length)).toBeGreaterThan(1.4);
  });
});
