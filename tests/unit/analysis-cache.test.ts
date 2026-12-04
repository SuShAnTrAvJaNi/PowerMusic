import { describe, expect, it } from 'vitest';
import { analysisWithCache, isUsableAnalysis, type AnalysisStore } from '../../src/audio/analysis-cache';
import { UNKNOWN_ANALYSIS, type TrackAnalysis } from '../../src/audio/analysis-client';

const MEASURED: TrackAnalysis = { bpm: 120, lufs: -14.2, truePeakDb: -0.8 };

function memoryStore(initial: Record<string, TrackAnalysis> = {}) {
  const rows = new Map(Object.entries(initial));
  const store: AnalysisStore & { rows: Map<string, TrackAnalysis> } = {
    rows,
    async get(fingerprint) {
      return rows.get(fingerprint);
    },
    async put(fingerprint, analysis) {
      rows.set(fingerprint, analysis);
    },
  };
  return store;
}

describe('isUsableAnalysis', () => {
  it('accepts measured values and an unknown BPM', () => {
    expect(isUsableAnalysis(MEASURED)).toBe(true);
    expect(isUsableAnalysis({ ...MEASURED, bpm: null })).toBe(true);
  });

  it('rejects unknown loudness, unknown true peak, or a non-finite BPM', () => {
    expect(isUsableAnalysis(UNKNOWN_ANALYSIS)).toBe(false);
    expect(isUsableAnalysis({ ...MEASURED, truePeakDb: Number.NaN })).toBe(false);
    expect(isUsableAnalysis({ ...MEASURED, bpm: Number.POSITIVE_INFINITY })).toBe(false);
  });
});

describe('analysisWithCache', () => {
  it('computes once on a miss and stores the measurement', async () => {
    const store = memoryStore();
    let calls = 0;
    const result = await analysisWithCache(store, 'fp-1', async () => {
      calls++;
      return MEASURED;
    });
    expect(result).toEqual(MEASURED);
    expect(calls).toBe(1);
    expect(store.rows.get('fp-1')).toEqual(MEASURED);
  });

  it('returns a stored measurement without computing again', async () => {
    const store = memoryStore({ 'fp-1': MEASURED });
    const result = await analysisWithCache(store, 'fp-1', async () => {
      throw new Error('should not compute');
    });
    expect(result).toEqual(MEASURED);
  });

  it('does not store unknown results, so they are retried next time', async () => {
    const store = memoryStore();
    const result = await analysisWithCache(store, 'fp-2', async () => UNKNOWN_ANALYSIS);
    expect(result).toEqual(UNKNOWN_ANALYSIS);
    expect(store.rows.has('fp-2')).toBe(false);
  });

  it('ignores an unusable stored row and recomputes', async () => {
    const store = memoryStore({ 'fp-3': UNKNOWN_ANALYSIS });
    const result = await analysisWithCache(store, 'fp-3', async () => MEASURED);
    expect(result).toEqual(MEASURED);
    expect(store.rows.get('fp-3')).toEqual(MEASURED);
  });

  it('falls back to computing when the store read fails', async () => {
    const broken: AnalysisStore = {
      get: async () => {
        throw new Error('read failed');
      },
      put: async () => {},
    };
    await expect(analysisWithCache(broken, 'fp-4', async () => MEASURED)).resolves.toEqual(MEASURED);
  });

  it('still returns the measurement when the store write fails', async () => {
    const broken: AnalysisStore = {
      get: async () => undefined,
      put: async () => {
        throw new Error('quota exceeded');
      },
    };
    await expect(analysisWithCache(broken, 'fp-5', async () => MEASURED)).resolves.toEqual(MEASURED);
  });

  it('works without a store, as a plain pass-through', async () => {
    await expect(analysisWithCache(null, 'fp-6', async () => MEASURED)).resolves.toEqual(MEASURED);
  });
});
