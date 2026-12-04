// Typed access to the IndexedDB stores. Every function opens its own transaction and
// resolves only after the transaction has committed.
import type { TrackRecord } from '../metadata/types';
import type { EqPreset, PresetBinding } from '../eq/types';
import { requestToPromise, transactionDone } from './idb';
import { ANALYSIS_CACHE_VERSION } from '../audio/analysis-cache';
import type { TrackAnalysis } from '../audio/analysis-client';

const TRACKS = 'tracks';
const BLOBS = 'blobs';
const ARTWORK = 'artwork';
const SETTINGS = 'settings';
const PRESETS = 'presets';
const BINDINGS = 'bindings';
const LYRICS = 'lyrics';
const ANALYSIS = 'analysis';

export async function listPresets(db: IDBDatabase): Promise<EqPreset[]> {
  const tx = db.transaction(PRESETS, 'readonly');
  const done = transactionDone(tx);
  const rows = await requestToPromise<EqPreset[]>(tx.objectStore(PRESETS).getAll());
  await done;
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}

export async function putPreset(db: IDBDatabase, preset: EqPreset): Promise<void> {
  const tx = db.transaction(PRESETS, 'readwrite');
  const done = transactionDone(tx);
  tx.objectStore(PRESETS).put(preset);
  await done;
}

export async function deletePreset(db: IDBDatabase, presetId: string): Promise<void> {
  const tx = db.transaction([PRESETS, BINDINGS], 'readwrite');
  const done = transactionDone(tx);
  tx.objectStore(PRESETS).delete(presetId);
  // Remove bindings that pointed at the deleted preset so resolution never finds a dangling id.
  const bindings = await requestToPromise<PresetBinding[]>(tx.objectStore(BINDINGS).getAll());
  for (const binding of bindings) {
    if (binding.presetId === presetId) tx.objectStore(BINDINGS).delete(binding.key);
  }
  await done;
}

export async function listBindings(db: IDBDatabase): Promise<PresetBinding[]> {
  const tx = db.transaction(BINDINGS, 'readonly');
  const done = transactionDone(tx);
  const rows = await requestToPromise<PresetBinding[]>(tx.objectStore(BINDINGS).getAll());
  await done;
  return rows;
}

export async function putBinding(db: IDBDatabase, binding: PresetBinding): Promise<void> {
  const tx = db.transaction(BINDINGS, 'readwrite');
  const done = transactionDone(tx);
  tx.objectStore(BINDINGS).put(binding);
  await done;
}

export async function deleteBinding(db: IDBDatabase, key: string): Promise<void> {
  const tx = db.transaction(BINDINGS, 'readwrite');
  const done = transactionDone(tx);
  tx.objectStore(BINDINGS).delete(key);
  await done;
}

interface StoredBlob {
  trackId: string;
  blob: Blob;
}

interface SettingRow {
  key: string;
  value: unknown;
}

export async function listTracks(db: IDBDatabase): Promise<TrackRecord[]> {
  const tx = db.transaction(TRACKS, 'readonly');
  const done = transactionDone(tx);
  const rows = await requestToPromise<TrackRecord[]>(tx.objectStore(TRACKS).getAll());
  await done;
  return rows.sort((a, b) => b.addedAt - a.addedAt);
}

export async function findTrackByFingerprint(
  db: IDBDatabase,
  fingerprint: string,
): Promise<TrackRecord | undefined> {
  const tx = db.transaction(TRACKS, 'readonly');
  const done = transactionDone(tx);
  const row = await requestToPromise<TrackRecord | undefined>(
    tx.objectStore(TRACKS).index('fingerprint').get(fingerprint),
  );
  await done;
  return row;
}

export async function saveTrack(
  db: IDBDatabase,
  track: TrackRecord,
  audio: Blob,
  artwork: Blob | null,
): Promise<void> {
  const tx = db.transaction([TRACKS, BLOBS, ARTWORK], 'readwrite');
  const done = transactionDone(tx);
  tx.objectStore(TRACKS).put(track);
  tx.objectStore(BLOBS).put({ trackId: track.id, blob: audio } satisfies StoredBlob);
  if (artwork) {
    tx.objectStore(ARTWORK).put({ trackId: track.id, blob: artwork } satisfies StoredBlob);
  }
  await done;
}

export async function deleteTrack(db: IDBDatabase, trackId: string): Promise<void> {
  const tx = db.transaction([TRACKS, BLOBS, ARTWORK, LYRICS], 'readwrite');
  const done = transactionDone(tx);
  tx.objectStore(TRACKS).delete(trackId);
  tx.objectStore(BLOBS).delete(trackId);
  tx.objectStore(ARTWORK).delete(trackId);
  tx.objectStore(LYRICS).delete(trackId);
  await done;
}

export interface LyricsRecord {
  trackId: string;
  format: 'lrc' | 'ttml';
  text: string;
}

export async function getLyrics(db: IDBDatabase, trackId: string): Promise<LyricsRecord | undefined> {
  const tx = db.transaction(LYRICS, 'readonly');
  const done = transactionDone(tx);
  const row = await requestToPromise<LyricsRecord | undefined>(tx.objectStore(LYRICS).get(trackId));
  await done;
  return row;
}

export async function putLyrics(db: IDBDatabase, record: LyricsRecord): Promise<void> {
  const tx = db.transaction(LYRICS, 'readwrite');
  const done = transactionDone(tx);
  tx.objectStore(LYRICS).put(record);
  await done;
}

export async function deleteLyrics(db: IDBDatabase, trackId: string): Promise<void> {
  const tx = db.transaction(LYRICS, 'readwrite');
  const done = transactionDone(tx);
  tx.objectStore(LYRICS).delete(trackId);
  await done;
}

export async function getAudioBlob(db: IDBDatabase, trackId: string): Promise<Blob | undefined> {
  const tx = db.transaction(BLOBS, 'readonly');
  const done = transactionDone(tx);
  const row = await requestToPromise<StoredBlob | undefined>(tx.objectStore(BLOBS).get(trackId));
  await done;
  return row?.blob;
}

export async function getArtworkBlob(db: IDBDatabase, trackId: string): Promise<Blob | undefined> {
  const tx = db.transaction(ARTWORK, 'readonly');
  const done = transactionDone(tx);
  const row = await requestToPromise<StoredBlob | undefined>(tx.objectStore(ARTWORK).get(trackId));
  await done;
  return row?.blob;
}

export async function getSetting<T>(db: IDBDatabase, key: string): Promise<T | undefined> {
  const tx = db.transaction(SETTINGS, 'readonly');
  const done = transactionDone(tx);
  const row = await requestToPromise<SettingRow | undefined>(tx.objectStore(SETTINGS).get(key));
  await done;
  return row?.value as T | undefined;
}

export async function setSetting(db: IDBDatabase, key: string, value: unknown): Promise<void> {
  const tx = db.transaction(SETTINGS, 'readwrite');
  const done = transactionDone(tx);
  tx.objectStore(SETTINGS).put({ key, value } satisfies SettingRow);
  await done;
}

export interface AnalysisRecord {
  fingerprint: string;
  version: number;
  bpm: number | null;
  lufs: number;
  truePeakDb: number;
}

export async function getAnalysis(db: IDBDatabase, fingerprint: string): Promise<TrackAnalysis | undefined> {
  const tx = db.transaction(ANALYSIS, 'readonly');
  const done = transactionDone(tx);
  const row = await requestToPromise<AnalysisRecord | undefined>(tx.objectStore(ANALYSIS).get(fingerprint));
  await done;
  // Measurements from an older algorithm version are treated as absent and recomputed.
  if (!row || row.version !== ANALYSIS_CACHE_VERSION) return undefined;
  return { bpm: row.bpm, lufs: row.lufs, truePeakDb: row.truePeakDb };
}

export async function putAnalysis(db: IDBDatabase, fingerprint: string, analysis: TrackAnalysis): Promise<void> {
  const tx = db.transaction(ANALYSIS, 'readwrite');
  const done = transactionDone(tx);
  const record: AnalysisRecord = {
    fingerprint,
    version: ANALYSIS_CACHE_VERSION,
    bpm: analysis.bpm,
    lufs: analysis.lufs,
    truePeakDb: analysis.truePeakDb,
  };
  tx.objectStore(ANALYSIS).put(record);
  await done;
}
