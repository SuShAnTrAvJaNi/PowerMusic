// Main-thread controller for the DSP AudioWorkletNode. The node is created in any BaseAudioContext
// (live or Offline) and talks to the worklet only through its MessagePort.
import { type ChainState, defaultChainState, type MainToWorklet, type WorkletToMain } from './state';

export const WORKLET_NAME = 'powermusic-dsp';
export const WORKLET_SCRIPT_PATH = 'worklets/dsp-processor.js';

export interface LimiterTelemetry {
  grDb: number;
  hold: boolean;
}

type LimiterListener = (telemetry: LimiterTelemetry) => void;

const moduleLoads = new WeakMap<BaseAudioContext, Promise<void>>();

function workletUrl(): string {
  return new URL(WORKLET_SCRIPT_PATH, document.baseURI).href;
}

function loadModule(context: BaseAudioContext): Promise<void> {
  let pending = moduleLoads.get(context);
  if (!pending) {
    pending = context.audioWorklet.addModule(workletUrl());
    moduleLoads.set(context, pending);
  }
  return pending;
}

export class DspNode {
  private readonly listeners = new Set<LimiterListener>();
  private readonly node: AudioWorkletNode;
  private readonly readyLatency: number;

  private constructor(node: AudioWorkletNode, latencySamples: number) {
    this.node = node;
    this.readyLatency = latencySamples;
    this.node.port.onmessage = (event: MessageEvent<WorkletToMain>) => {
      if (event.data.type === 'telemetry') {
        const telemetry = { grDb: event.data.limiterGrDb, hold: event.data.limiterHold };
        for (const listener of this.listeners) listener(telemetry);
      }
    };
  }

  static async create(context: BaseAudioContext, initial: ChainState = defaultChainState()): Promise<DspNode> {
    await loadModule(context);
    // The initial state is passed in processorOptions so it is applied before the first block.
    const node = new AudioWorkletNode(context, WORKLET_NAME, {
      numberOfInputs: 2,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      channelCount: 2,
      channelCountMode: 'explicit',
      channelInterpretation: 'speakers',
      processorOptions: { state: initial },
    });
    const latency = await new Promise<number>((resolve) => {
      node.port.addEventListener('message', function onReady(event: MessageEvent<WorkletToMain>) {
        if (event.data.type === 'ready') {
          node.port.removeEventListener('message', onReady);
          resolve(event.data.latencySamples);
        }
      });
      node.port.start();
    });
    return new DspNode(node, latency);
  }

  get audioNode(): AudioWorkletNode {
    return this.node;
  }

  get latencySamples(): number {
    return this.readyLatency;
  }

  setState(state: ChainState): void {
    const message: MainToWorklet = { type: 'state', state };
    this.node.port.postMessage(message);
  }

  setVolume(volume: number): void {
    const message: MainToWorklet = { type: 'volume', volume: Math.min(1, Math.max(0, volume)) };
    this.node.port.postMessage(message);
  }

  onLimiter(listener: LimiterListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  dispose(): void {
    this.listeners.clear();
    this.node.port.onmessage = null;
    this.node.port.close();
    this.node.disconnect();
  }
}
