// Main-thread client for the analysis worker. When Worker is unavailable, analysis resolves to
// unknown values and stretching returns the original buffer, so playback still works.
import type { AnalysisRequest, AnalysisResponse } from './analysis.worker';
import { audioBufferFromChannels, copyChannels } from './decode';

export interface TrackAnalysis {
  bpm: number | null;
  lufs: number;
  truePeakDb: number;
}

export const UNKNOWN_ANALYSIS: TrackAnalysis = { bpm: null, lufs: Number.NaN, truePeakDb: Number.NaN };

interface Pending {
  resolve: (response: AnalysisResponse) => void;
  reject: (error: Error) => void;
}

export class AnalysisClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();

  constructor() {
    if (typeof Worker === 'undefined') return;
    try {
      const worker = new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (event: MessageEvent<AnalysisResponse>) => this.settle(event.data);
      worker.onerror = (event: ErrorEvent) => this.failAll(new Error(event.message || 'Analysis worker failed'));
      this.worker = worker;
    } catch {
      this.worker = null;
    }
  }

  get available(): boolean {
    return this.worker !== null;
  }

  analyse(buffer: AudioBuffer): Promise<TrackAnalysis> {
    if (!this.worker) return Promise.resolve(UNKNOWN_ANALYSIS);
    const channels = copyChannels(buffer);
    const id = this.nextId++;
    const request: AnalysisRequest = { type: 'analyze', id, sampleRate: buffer.sampleRate, channels };
    return this.request(request, channels.map((channel) => channel.buffer as ArrayBuffer))
      .then((response) =>
        response.type === 'analysis'
          ? { bpm: response.bpm, lufs: response.lufs, truePeakDb: response.truePeakDb }
          : UNKNOWN_ANALYSIS,
      )
      .catch(() => UNKNOWN_ANALYSIS);
  }

  stretch(buffer: AudioBuffer, factor: number): Promise<AudioBuffer> {
    if (!this.worker || Math.abs(factor - 1) < 1e-3) return Promise.resolve(buffer);
    const channels = copyChannels(buffer);
    const id = this.nextId++;
    const request: AnalysisRequest = { type: 'stretch', id, factor, channels };
    return this.request(request, channels.map((channel) => channel.buffer as ArrayBuffer))
      .then((response) =>
        response.type === 'stretched' ? audioBufferFromChannels(response.channels, buffer.sampleRate) : buffer,
      )
      .catch(() => buffer);
  }

  dispose(): void {
    this.failAll(new Error('Analysis client disposed'));
  }

  private request(message: AnalysisRequest, transfer: Transferable[]): Promise<AnalysisResponse> {
    const worker = this.worker;
    if (!worker) return Promise.reject(new Error('Analysis worker unavailable'));
    return new Promise<AnalysisResponse>((resolve, reject) => {
      this.pending.set(message.id, { resolve, reject });
      worker.postMessage(message, transfer);
    });
  }

  private settle(response: AnalysisResponse): void {
    const entry = this.pending.get(response.id);
    if (!entry) return;
    this.pending.delete(response.id);
    if (response.type === 'error') entry.reject(new Error(response.message));
    else entry.resolve(response);
  }

  private failAll(error: Error): void {
    for (const entry of this.pending.values()) entry.reject(error);
    this.pending.clear();
    this.worker?.terminate();
    this.worker = null;
  }
}
