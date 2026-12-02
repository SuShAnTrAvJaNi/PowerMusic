// Parses tags, artwork and stream info off the main thread. Reads only the byte ranges it needs.
import { parseAudioFile } from '../metadata/container';
import type { ParseRequest, ParseResponse } from '../metadata/protocol';
import { fileByteSource } from '../metadata/source';

interface WorkerScope {
  postMessage(message: ParseResponse, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent<ParseRequest>) => void) | null;
}

const scope = self as unknown as WorkerScope;

scope.onmessage = (event: MessageEvent<ParseRequest>) => {
  const request = event.data;
  if (request.type !== 'parse') return;
  void handleParse(request);
};

async function handleParse(request: ParseRequest): Promise<void> {
  try {
    const metadata = await parseAudioFile(fileByteSource(request.file));
    const transfer: Transferable[] = metadata.artwork ? [metadata.artwork.bytes] : [];
    scope.postMessage({ type: 'parsed', requestId: request.requestId, metadata }, transfer);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown parse failure';
    scope.postMessage({ type: 'error', requestId: request.requestId, message });
  }
}
