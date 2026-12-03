// Worker for CPU-heavy track work: BPM estimation, BS.1770 loudness, true peak, and WSOLA
// time-stretching. Inputs arrive as transferred channel arrays, so the main thread never blocks.
import { integratedLoudnessLufs, truePeakDbfs } from './loudness';
import { estimateBpm, wsolaStretch } from './automix';

export type AnalysisRequest =
  | { type: 'analyze'; id: number; sampleRate: number; channels: Float32Array[] }
  | { type: 'stretch'; id: number; factor: number; channels: Float32Array[] };

export type AnalysisResponse =
  | { type: 'analysis'; id: number; bpm: number | null; lufs: number; truePeakDb: number }
  | { type: 'stretched'; id: number; channels: Float32Array[] }
  | { type: 'error'; id: number; message: string };

export interface HandledRequest {
  response: AnalysisResponse;
  transfer: Transferable[];
}

function mixdown(channels: readonly Float32Array[]): Float32Array {
  const length = channels[0]?.length ?? 0;
  const mono = new Float32Array(length);
  const scale = 1 / Math.max(1, channels.length);
  for (const channel of channels) {
    for (let i = 0; i < length; i++) mono[i] = (mono[i] ?? 0) + (channel[i] ?? 0) * scale;
  }
  return mono;
}

// Pure request handler. Exported so unit tests can exercise it without a Worker.
export function handleAnalysisRequest(request: AnalysisRequest): HandledRequest {
  if (request.type === 'analyze') {
    const bpm = estimateBpm(mixdown(request.channels), request.sampleRate);
    const lufs = integratedLoudnessLufs(request.channels, request.sampleRate);
    const truePeakDb = truePeakDbfs(request.channels);
    return {
      response: { type: 'analysis', id: request.id, bpm, lufs, truePeakDb },
      transfer: [],
    };
  }
  const channels = wsolaStretch(request.channels, request.factor);
  return {
    response: { type: 'stretched', id: request.id, channels },
    transfer: channels.map((channel) => channel.buffer as ArrayBuffer),
  };
}

type WorkerScope = {
  onmessage: ((event: MessageEvent<AnalysisRequest>) => void) | null;
  postMessage(message: AnalysisResponse, transfer: Transferable[]): void;
};

// Attach the message handler only inside a real worker (not in Window or Node).
if (typeof window === 'undefined' && typeof self !== 'undefined') {
  const scope = self as unknown as WorkerScope;
  scope.onmessage = (event: MessageEvent<AnalysisRequest>) => {
    const request = event.data;
    try {
      const handled = handleAnalysisRequest(request);
      scope.postMessage(handled.response, handled.transfer);
    } catch (error) {
      scope.postMessage(
        { type: 'error', id: request.id, message: error instanceof Error ? error.message : String(error) },
        [],
      );
    }
  };
}
