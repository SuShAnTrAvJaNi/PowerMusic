import { ingestFiles, type IngestResult } from '../../metadata/ingest';
import type { TrackRecord } from '../../metadata/types';
import { deleteTrack, getArtworkBlob, listTracks } from '../../persistence/repos';
import { el, messageOf, setStatus } from '../dom';

const AUDIO_ACCEPT = 'audio/*,.flac,.mp3,.m4a,.aac,.wav,.ogg,.opus';

export interface LibraryOptions {
  persistent: boolean;
  // Called when a row is tapped. The queue is the library in its displayed order.
  onPlay?: (queue: TrackRecord[], index: number) => void;
}

export function mountLibrary(root: HTMLElement, db: IDBDatabase, options: LibraryOptions): void {
  const heading = el('h2', '', 'Library');
  const importLabel = el('label', 'button button-primary', 'Import audio');
  importLabel.htmlFor = 'file-input';
  const toolbar = el('div', 'library-toolbar');
  toolbar.append(heading, importLabel);

  const summary = el('p', 'muted', 'Loading library…');

  const input = el('input', 'visually-hidden');
  input.id = 'file-input';
  input.type = 'file';
  input.multiple = true;
  input.accept = AUDIO_ACCEPT;

  const list = el('ul', 'track-list');
  list.setAttribute('data-testid', 'track-list');

  root.replaceChildren(toolbar, summary, input, list);

  // Object URLs for artwork are revoked whenever the list is rebuilt.
  let objectUrls: string[] = [];
  let generation = 0;

  async function render(): Promise<void> {
    const current = ++generation;
    const tracks = await listTracks(db);
    const artwork = await Promise.all(
      tracks.map((track) => (track.hasArtwork ? getArtworkBlob(db, track.id) : Promise.resolve(undefined))),
    );
    if (current !== generation) return;

    const nextUrls: string[] = [];
    const rows = tracks.map((track, index) => {
      const blob = artwork[index];
      const artUrl = blob ? URL.createObjectURL(blob) : null;
      if (artUrl) nextUrls.push(artUrl);
      return buildRow(
        track,
        artUrl,
        () => {
          void removeTrack(track);
        },
        () => options.onPlay?.(tracks, index),
      );
    });

    list.replaceChildren(...rows);
    for (const url of objectUrls) URL.revokeObjectURL(url);
    objectUrls = nextUrls;

    const noun = tracks.length === 1 ? 'track' : 'tracks';
    const storage = options.persistent ? 'persistent' : 'may be cleared by the browser';
    summary.textContent = `${tracks.length} ${noun} · storage is ${storage}`;
  }

  async function removeTrack(track: TrackRecord): Promise<void> {
    try {
      await deleteTrack(db, track.id);
      setStatus(`Removed ${track.title}.`);
      await render();
    } catch (error) {
      setStatus(messageOf(error), 'error');
    }
  }

  async function importSelected(): Promise<void> {
    const files = input.files ? Array.from(input.files) : [];
    input.value = '';
    if (files.length === 0) return;

    setStatus(`Importing ${files.length} ${files.length === 1 ? 'file' : 'files'}…`);
    try {
      const results = await ingestFiles(db, files);
      const hasFailure = results.some((result) => result.outcome === 'failed');
      setStatus(summarise(results), hasFailure ? 'error' : 'info');
      await render();
    } catch (error) {
      setStatus(messageOf(error), 'error');
    }
  }

  input.addEventListener('change', () => {
    void importSelected();
  });

  render().catch((error: unknown) => {
    setStatus(messageOf(error), 'error');
  });
}

function buildRow(
  track: TrackRecord,
  artUrl: string | null,
  onRemove: () => void,
  onPlay: () => void,
): HTMLLIElement {
  const row = el('li', 'track-row');
  row.setAttribute('data-testid', 'track-row');
  row.dataset.trackId = track.id;
  row.tabIndex = 0;
  row.setAttribute('role', 'button');
  row.setAttribute('aria-label', `Play ${track.title}`);
  row.addEventListener('click', onPlay);
  row.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onPlay();
    }
  });

  const art = el('img', 'track-art');
  art.alt = '';
  art.width = 56;
  art.height = 56;
  art.decoding = 'async';
  if (artUrl) {
    art.src = artUrl;
  } else {
    art.classList.add('track-art--empty');
  }

  const meta = el('div', 'track-meta');
  meta.append(
    el('span', 'track-title', track.title),
    el('span', 'track-subtitle', `${track.artist} · ${track.album}`),
    el('span', 'track-details', describe(track)),
  );

  const remove = el('button', 'icon-button', 'Remove');
  remove.type = 'button';
  remove.setAttribute('aria-label', `Remove ${track.title}`);
  remove.addEventListener('click', (event) => {
    event.stopPropagation();
    onRemove();
  });

  row.append(art, meta, remove);
  return row;
}

function describe(track: TrackRecord): string {
  const parts = [formatDuration(track.durationSec), track.format.toUpperCase()];
  if (track.sampleRate) parts.push(`${(track.sampleRate / 1000).toFixed(1)} kHz`);
  return parts.join(' · ');
}

export function formatDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return '—';
  const total = Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (value: number): string => value.toString().padStart(2, '0');
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(secs)}` : `${minutes}:${pad(secs)}`;
}

function summarise(results: IngestResult[]): string {
  const added = results.filter((result) => result.outcome === 'added').length;
  const duplicates = results.filter((result) => result.outcome === 'duplicate').length;
  const parts = [`Added ${added}`];
  if (duplicates > 0) parts.push(`${duplicates} duplicate${duplicates === 1 ? '' : 's'} skipped`);
  for (const result of results) {
    if (result.outcome === 'failed') parts.push(`${result.name}: ${result.message ?? 'failed'}`);
  }
  return parts.join(' · ');
}
