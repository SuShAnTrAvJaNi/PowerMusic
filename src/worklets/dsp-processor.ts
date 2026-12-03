// AudioWorklet entry point. Bundled to public/worklets/dsp-processor.js by scripts/build-worklet.mjs.
// All parameter updates arrive over the MessagePort. No SharedArrayBuffer is used.
import { finiteOr, isRecord } from '../dsp/bands';
import { DspChain } from './chain';
import { sanitizeChainState, type WorkletToMain } from './state';

const WORKLET_NAME = 'powermusic-dsp';
const TELEMETRY_HZ = 10;

interface WorkletPort {
  postMessage(message: WorkletToMain): void;
  onmessage: ((event: { data: unknown }) => void) | null;
}

interface WorkletBase {
  readonly port: WorkletPort;
}

// The initial chain state travels in processorOptions. Messages posted before the processor
// exists can be dropped, so the first state must not depend on a message.
interface ProcessorOptions {
  processorOptions?: { state?: unknown };
}

interface WorkletScope {
  AudioWorkletProcessor?: new (options?: ProcessorOptions) => WorkletBase;
  registerProcessor?: (name: string, ctor: unknown) => void;
  sampleRate?: number;
}

const scope = globalThis as unknown as WorkletScope;

if (typeof scope.AudioWorkletProcessor === 'function' && typeof scope.registerProcessor === 'function') {
  const Base = scope.AudioWorkletProcessor;
  const sampleRateHz = scope.sampleRate ?? 48000;

  class DspProcessor extends Base {
    private readonly chain: DspChain;
    private readonly telemetryIntervalSamples: number;
    private samplesSinceTelemetry = 0;

    constructor(options?: ProcessorOptions) {
      super();
      this.chain = new DspChain(sampleRateHz);
      this.chain.setState(sanitizeChainState(options?.processorOptions?.state));
      this.telemetryIntervalSamples = Math.max(1, Math.round(sampleRateHz / TELEMETRY_HZ));
      this.port.onmessage = (event) => this.handleMessage(event.data);
      this.port.postMessage({ type: 'ready', latencySamples: this.chain.latencySamples });
    }

    private handleMessage(message: unknown): void {
      if (!isRecord(message)) return;
      if (message.type === 'state') {
        this.chain.setState(sanitizeChainState(message.state));
      } else if (message.type === 'volume') {
        this.chain.setVolume(Math.min(1, Math.max(0, finiteOr(message.volume, 1))));
      }
    }

    process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
      const output = outputs[0];
      if (!output) return true;
      const input = inputs[0] ?? [];
      const stem = inputs[1] ?? [];
      const inL = input[0];
      const inR = input[1] ?? inL;
      const stemL = stem[0];
      const stemR = stem[1] ?? stemL;
      const hasStem = stemL !== undefined;
      const outL = output[0];
      const outR = output[1] ?? outL;
      const frames = outL?.length ?? outR?.length ?? 0;

      for (let i = 0; i < frames; i++) {
        this.chain.process(
          inL?.[i] ?? 0,
          inR?.[i] ?? 0,
          stemL?.[i] ?? 0,
          stemR?.[i] ?? 0,
          hasStem,
        );
        if (outL) outL[i] = this.chain.outL;
        if (outR) outR[i] = this.chain.outR;
      }

      this.samplesSinceTelemetry += frames;
      if (this.samplesSinceTelemetry >= this.telemetryIntervalSamples) {
        this.samplesSinceTelemetry = 0;
        this.port.postMessage({
          type: 'telemetry',
          limiterGrDb: this.chain.limiterGrDb,
          limiterHold: this.chain.limiterHold,
        });
      }
      return true;
    }
  }

  scope.registerProcessor?.(WORKLET_NAME, DspProcessor);
}
