// Main-thread ingest: fingerprint, dedupe, parse in the worker, persist to IndexedDB.
import { findTrackByFingerprint, saveTrack } from '../persistence/repos';
import type { ParseRequest, ParseResponse } from './protocol';
import type { ParsedMetadata, TrackRecord } from './types';

export type IngestOutcome = 'added' | 'duplicate' | 'failed';

export interface IngestResult {
  name: string;
  outcome: IngestOutcome;
  message?: string;
}

interface Pending {
  resolve(metadata: ParsedMetadata): void;
  reject(error: Error): void;
}

let worker: Worker | null = null;
let nextRequestId = 1;
const pending = new Map<number, Pending>();

function getWorker(): Worker {
  if (worker) return worker;
  const created = new Worker(new URL('../workers/metadata.worker.ts', import.meta.url), {
    type: 'module',
    name: 'metadata',
  });
  created.addEventListener('message', (event: MessageEvent<ParseResponse>) => {
    const response = event.data;
    const entry = pending.get(response.requestId);
    if (!entry) return;
    pending.delete(response.requestId);
    if (response.type === 'parsed') {
      entry.resolve(response.metadata);
    } else {
      entry.reject(new Error(response.message));
    }
  });
  created.addEventListener('error', (event: ErrorEvent) => {
    const error = new Error(event.message || 'Metadata worker failed');
    for (const entry of pending.values()) entry.reject(error);
    pending.clear();
    created.terminate();
    worker = null;
  });
  worker = created;
  return created;
}

function parseInWorker(file: File): Promise<ParsedMetadata> {
  const requestId = nextRequestId++;
  return new Promise<ParsedMetadata>((resolve, reject) => {
    pending.set(requestId, { resolve, reject });
    const request: ParseRequest = { type: 'parse', requestId, file };
    getWorker().postMessage(request);
  });
}

export async function ingestFiles(db: IDBDatabase, files: readonly File[]): Promise<IngestResult[]> {
  const results: IngestResult[] = [];
  for (const file of files) {
    results.push(await ingestOne(db, file));
  }
  return results;
}

async function ingestOne(db: IDBDatabase, file: File): Promise<IngestResult> {
  try {
    const fingerprint = await fingerprintOf(file);
    if (await findTrackByFingerprint(db, fingerprint)) {
      return { name: file.name, outcome: 'duplicate' };
    }
    const metadata = await parseInWorker(file);
    // Phase 1 parses MP3 and FLAC only. Other containers are rejected until the Phase 2 decode path.
    if (metadata.audio.format !== 'mp3' && metadata.audio.format !== 'flac') {
      throw new Error('Unsupported format: Phase 1 imports MP3 and FLAC');
    }
    const record = buildTrackRecord(file, fingerprint, metadata);
    const artwork = metadata.artwork
      ? new Blob([metadata.artwork.bytes], { type: metadata.artwork.mime })
      : null;
    await saveTrack(db, record, file, artwork);
    return { name: file.name, outcome: 'added' };
  } catch (error) {
    return {
      name: file.name,
      outcome: 'failed',
      message: error instanceof Error ? error.message : 'Import failed',
    };
  }
}

// Content identity for dedupe: file size plus a SHA-256 of the first and last 64 KB. This
// stays stable when a file is copied or synced (which changes lastModified) and reads only
// 128 KB regardless of file size.
const FINGERPRINT_WINDOW = 64 * 1024;

export async function fingerprintOf(file: File): Promise<string> {
  const head = await file.slice(0, FINGERPRINT_WINDOW).arrayBuffer();
  const tailStart = Math.max(0, file.size - FINGERPRINT_WINDOW);
  const tail = await file.slice(tailStart, file.size).arrayBuffer();
  const combined = new Uint8Array(head.byteLength + tail.byteLength);
  combined.set(new Uint8Array(head), 0);
  combined.set(new Uint8Array(tail), head.byteLength);
  const digest = await crypto.subtle.digest('SHA-256', combined);
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${file.size}:${hex}`;
}

function buildTrackRecord(file: File, fingerprint: string, metadata: ParsedMetadata): TrackRecord {
  const { tags, audio, replayGain } = metadata;
  return {
    id: crypto.randomUUID(),
    fingerprint,
    fileName: file.name,
    fileSize: file.size,
    fileType: file.type,
    lastModified: file.lastModified,
    title: tags.title ?? stripExtension(file.name),
    artist: tags.artist ?? 'Unknown Artist',
    album: tags.album ?? 'Unknown Album',
    albumArtist: tags.albumArtist ?? tags.artist ?? '',
    trackNumber: tags.trackNumber ?? null,
    discNumber: tags.discNumber ?? null,
    year: tags.year ?? '',
    genre: tags.genre ?? '',
    format: audio.format,
    sampleRate: audio.sampleRate,
    channels: audio.channels,
    bitDepth: audio.bitDepth,
    durationSec: audio.durationSec,
    durationSource: audio.durationSource,
    replayGain,
    hasArtwork: metadata.artwork !== null,
    addedAt: Date.now(),
  };
}

function stripExtension(name: string): string {
  const stripped = name.replace(/\.[^.]+$/, '');
  return stripped.length > 0 ? stripped : name;
}
