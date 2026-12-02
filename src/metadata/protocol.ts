import type { ParsedMetadata } from './types';

// Message contract between the main thread and the metadata worker.
export interface ParseRequest {
  type: 'parse';
  requestId: number;
  file: File;
}

export type ParseResponse =
  | { type: 'parsed'; requestId: number; metadata: ParsedMetadata }
  | { type: 'error'; requestId: number; message: string };
