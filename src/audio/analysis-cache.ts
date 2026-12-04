// Persistent cache for per-track analysis (BS.1770 loudness, true peak, BPM). Entries are keyed by
// the track's content fingerprint, so a re-imported copy of the same file reuses the measurement.
// Results from a worker that was unavailable or failed are never stored, so they are retried later.
import type { TrackAnalysis } from './analysis-client';

// Bump when the analysis algorithm changes so stale measurements are recomputed.
export const ANALYSIS_CACHE_VERSION = 1;

export interface AnalysisStore {
  get(fingerprint: string): Promise<TrackAnalysis | undefined>;
  put(fingerprint: string, analysis: TrackAnalysis): Promise<void>;
}

export function isUsableAnalysis(analysis: TrackAnalysis): boolean {
  const bpmOk = analysis.bpm === null || Number.isFinite(analysis.bpm);
  return bpmOk && Number.isFinite(analysis.lufs) && Number.isFinite(analysis.truePeakDb);
}

// Read-through cache. Storage failures never block playback: they fall back to computing the value.
export async function analysisWithCache(
  store: AnalysisStore | null,
  fingerprint: string,
  compute: () => Promise<TrackAnalysis>,
): Promise<TrackAnalysis> {
  if (store) {
    try {
      const hit = await store.get(fingerprint);
      if (hit && isUsableAnalysis(hit)) return hit;
    } catch {
      // Unreadable cache entry: compute the value below.
    }
  }
  const fresh = await compute();
  if (store && isUsableAnalysis(fresh)) {
    try {
      await store.put(fingerprint, fresh);
    } catch {
      // A full or blocked database must not interrupt playback.
    }
  }
  return fresh;
}
