// Typed access to the IndexedDB stores. Every function opens its own transaction and
// resolves only after the transaction has committed.
import type { TrackRecord } from '../metadata/types';
import { requestToPromise, transactionDone } from './idb';

const TRACKS = 'tracks';
const BLOBS = 'blobs';
const ARTWORK = 'artwork';
const SETTINGS = 'settings';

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
  const tx = db.transaction([TRACKS, BLOBS, ARTWORK], 'readwrite');
  const done = transactionDone(tx);
  tx.objectStore(TRACKS).delete(trackId);
  tx.objectStore(BLOBS).delete(trackId);
  tx.objectStore(ARTWORK).delete(trackId);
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
