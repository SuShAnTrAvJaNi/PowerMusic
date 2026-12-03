import { expect, test, type Page } from '@playwright/test';

// Renders real audio through the built AudioWorklet inside Chromium using an OfflineAudioContext.
// Each case loads the app page (so the worklet URL resolves exactly as in production), then runs
// the graph in the page and returns only numbers, keeping the transfer small.

const DEV = process.env.PM_TARGET === 'dev';
const APP_PATH = DEV ? '/' : '/PowerMusic/';
const SAMPLE_RATE = 48000;

interface RenderCase {
  amplitude: number;
  frequencyHz: number;
  seconds: number;
  sourceChannels: 1 | 2;
  state: Record<string, unknown>;
}

interface RenderResult {
  latency: number | undefined;
  leftRms: number;
  rightRms: number;
  leftPeak: number;
  rightPeak: number;
  messageTypes: string[];
}

const baseState = {
  volume: 1,
  preampDb: 0,
  soundCheckDb: 0,
  sing: { amount: 0, mode: 'spectral' },
  eqEnabled: true,
  eqMode: 'parametric',
  increasedAccuracy: false,
  bands: [],
  tone: {
    bass: { gainDb: 0, frequencyHz: 90, q: 0.71 },
    treble: { gainDb: 0, frequencyHz: 10000, q: 0.71 },
    smoothGains: true,
  },
  enhancer: { enabled: false },
  balance: 0,
  compressor: {
    enabled: false,
    thresholdDb: -20,
    ratio: 2,
    attackMs: 10,
    releaseMs: 120,
    makeupDb: 0,
    crossoverHz: 20,
  },
  limiter: { enabled: true, ceilingDb: 0, releaseMs: 60 },
};

async function render(page: Page, renderCase: RenderCase): Promise<RenderResult> {
  return page.evaluate(
    async ({ workletPath, sampleRate, c }) => {
      const length = Math.round(sampleRate * c.seconds);
      const ctx = new OfflineAudioContext({ numberOfChannels: 2, length, sampleRate });
      await ctx.audioWorklet.addModule(new URL(workletPath, document.baseURI).href);

      const source = ctx.createBuffer(c.sourceChannels, length, sampleRate);
      for (let ch = 0; ch < c.sourceChannels; ch++) {
        const data = source.getChannelData(ch);
        for (let i = 0; i < length; i++) {
          data[i] = c.amplitude * Math.sin((2 * Math.PI * c.frequencyHz * i) / sampleRate);
        }
      }

      const player = ctx.createBufferSource();
      player.buffer = source;

      const node = new AudioWorkletNode(ctx, 'powermusic-dsp', {
        numberOfInputs: 2,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        channelCount: 2,
        channelCountMode: 'explicit',
        channelInterpretation: 'speakers',
        processorOptions: { state: c.state },
      });

      const messages: Array<{ type: string; latencySamples?: number }> = [];
      node.port.onmessage = (event: MessageEvent) => messages.push(event.data);

      player.connect(node);
      node.connect(ctx.destination);
      player.start();

      const rendered = await ctx.startRendering();
      await new Promise((resolve) => setTimeout(resolve, 100));

      const rms = (data: Float32Array, from: number, to: number): number => {
        let sum = 0;
        for (let i = from; i < to; i++) sum += (data[i] ?? 0) ** 2;
        return Math.sqrt(sum / (to - from));
      };
      const peak = (data: Float32Array, from: number): number => {
        let max = 0;
        for (let i = from; i < data.length; i++) max = Math.max(max, Math.abs(data[i] ?? 0));
        return max;
      };

      const left = rendered.getChannelData(0);
      const right = rendered.getChannelData(1);
      const from = Math.round(sampleRate * 0.2);
      const ready = messages.find((message) => message.type === 'ready');
      return {
        latency: ready?.latencySamples,
        leftRms: rms(left, from, length),
        rightRms: rms(right, from, length),
        leftPeak: peak(left, from),
        rightPeak: peak(right, from),
        messageTypes: messages.map((message) => message.type),
      };
    },
    { workletPath: 'worklets/dsp-processor.js', sampleRate: SAMPLE_RATE, c: renderCase },
  ) as Promise<RenderResult>;
}

test.describe('AudioWorklet DSP graph', () => {
  let pageErrors: string[];

  test.beforeEach(async ({ page }) => {
    pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') pageErrors.push(message.text());
    });
    await page.goto(APP_PATH);
  });

  test.afterEach(() => {
    expect(pageErrors).toEqual([]);
  });

  test('registers, reports 240-sample latency at 48 kHz and produces output', async ({ page }) => {
    const result = await render(page, {
      amplitude: 0.1,
      frequencyHz: 1000,
      seconds: 0.5,
      sourceChannels: 2,
      state: baseState,
    });
    expect(result.messageTypes).toContain('ready');
    expect(result.latency).toBe(240);
    expect(result.leftRms).toBeGreaterThan(0.05);
  });

  test('applies a +6 dB parametric peaking band at 1 kHz', async ({ page }) => {
    const result = await render(page, {
      amplitude: 0.1,
      frequencyHz: 1000,
      seconds: 0.6,
      sourceChannels: 2,
      state: {
        ...baseState,
        bands: [{ enabled: true, type: 'peaking', frequencyHz: 1000, gainDb: 6, q: 1, routing: 'stereo' }],
      },
    });
    const gainDb = 20 * Math.log10(result.leftRms / (0.1 / Math.SQRT2));
    expect(gainDb).toBeCloseTo(6, 0);
    expect(gainDb).toBeCloseTo(20 * Math.log10(result.rightRms / (0.1 / Math.SQRT2)), 1);
  });

  test('routes a band to the left channel only', async ({ page }) => {
    const result = await render(page, {
      amplitude: 0.1,
      frequencyHz: 1000,
      seconds: 0.6,
      sourceChannels: 2,
      state: {
        ...baseState,
        bands: [{ enabled: true, type: 'peaking', frequencyHz: 1000, gainDb: 6, q: 1, routing: 'left' }],
      },
    });
    const leftDb = 20 * Math.log10(result.leftRms / (0.1 / Math.SQRT2));
    const rightDb = 20 * Math.log10(result.rightRms / (0.1 / Math.SQRT2));
    expect(leftDb).toBeCloseTo(6, 0);
    expect(rightDb).toBeCloseTo(0, 1);
  });

  test('limits peaks to the 0 dBFS ceiling', async ({ page }) => {
    const result = await render(page, {
      amplitude: 1.5,
      frequencyHz: 1000,
      seconds: 0.5,
      sourceChannels: 2,
      state: baseState,
    });
    expect(result.leftPeak).toBeLessThanOrEqual(1.001);
    expect(result.rightPeak).toBeLessThanOrEqual(1.001);
  });

  test('silences the right channel at full left balance', async ({ page }) => {
    const result = await render(page, {
      amplitude: 0.3,
      frequencyHz: 440,
      seconds: 0.4,
      sourceChannels: 2,
      state: { ...baseState, balance: -1 },
    });
    expect(result.rightPeak).toBe(0);
    expect(result.leftPeak).toBeGreaterThan(0.2);
  });
});
