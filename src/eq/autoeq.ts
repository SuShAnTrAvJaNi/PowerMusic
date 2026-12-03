// AutoEQ headphone correction profiles. The index is small and bundled; each profile lives in its
// own shard that is fetched on demand and cached by the Service Worker.
import { type BandSpec, sanitizeBand, isRecord, finiteOr } from '../dsp/bands';
import { type FilterType } from '../dsp/biquad';

export const AUTOEQ_INDEX_SCHEMA = 'powermusic.autoeq-index.v1';
export const AUTOEQ_PROFILE_SCHEMA = 'powermusic.autoeq.v1';
export const AUTOEQ_INDEX_PATH = 'data/autoeq/index.json';

export interface AutoEqIndexEntry {
  id: string;
  name: string;
  source: string;
  shard: string;
}

export interface AutoEqIndex {
  schema: typeof AUTOEQ_INDEX_SCHEMA;
  attribution: string;
  profiles: AutoEqIndexEntry[];
}

export interface AutoEqBand {
  type: FilterType;
  frequencyHz: number;
  gainDb: number;
  q: number;
}

export interface AutoEqProfile {
  schema: typeof AUTOEQ_PROFILE_SCHEMA;
  id: string;
  name: string;
  source: string;
  attribution: string;
  preampDb: number;
  bands: AutoEqBand[];
}

const FILTER_TYPES: readonly FilterType[] = ['peaking', 'lowshelf', 'highshelf', 'lowpass', 'highpass', 'bandpass'];

function requireString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`AutoEQ ${label} must be a non-empty string`);
  }
  return value;
}

export function validateIndex(input: unknown): AutoEqIndex {
  if (!isRecord(input) || input.schema !== AUTOEQ_INDEX_SCHEMA) {
    throw new Error('Not a PowerMusic AutoEQ index');
  }
  const profiles = Array.isArray(input.profiles) ? input.profiles : [];
  return {
    schema: AUTOEQ_INDEX_SCHEMA,
    attribution: requireString(input.attribution, 'index attribution'),
    profiles: profiles.map((entry, index) => {
      if (!isRecord(entry)) throw new Error(`AutoEQ index entry ${index} is not an object`);
      return {
        id: requireString(entry.id, `index id ${index}`),
        name: requireString(entry.name, `index name ${index}`),
        source: requireString(entry.source, `index source ${index}`),
        shard: requireString(entry.shard, `index shard ${index}`),
      };
    }),
  };
}

export function validateProfile(input: unknown): AutoEqProfile {
  if (!isRecord(input) || input.schema !== AUTOEQ_PROFILE_SCHEMA) {
    throw new Error('Not a PowerMusic AutoEQ profile');
  }
  const bands = Array.isArray(input.bands) ? input.bands : [];
  return {
    schema: AUTOEQ_PROFILE_SCHEMA,
    id: requireString(input.id, 'profile id'),
    name: requireString(input.name, 'profile name'),
    source: requireString(input.source, 'profile source'),
    attribution: requireString(input.attribution, 'profile attribution'),
    preampDb: finiteOr(input.preampDb, 0),
    bands: bands.map((band) => {
      const source = isRecord(band) ? band : {};
      const type = FILTER_TYPES.includes(source.type as FilterType) ? (source.type as FilterType) : 'peaking';
      return {
        type,
        frequencyHz: finiteOr(source.frequencyHz, 1000),
        gainDb: finiteOr(source.gainDb, 0),
        q: finiteOr(source.q, 0.71),
      };
    }),
  };
}

// Converts a validated profile into DSP bands. Ranges are clamped by sanitizeBand.
export function profileToBands(profile: AutoEqProfile): BandSpec[] {
  return profile.bands.map((band) =>
    sanitizeBand({ enabled: true, type: band.type, frequencyHz: band.frequencyHz, gainDb: band.gainDb, q: band.q, routing: 'stereo' }),
  );
}

export async function fetchIndex(baseUrl: string = document.baseURI): Promise<AutoEqIndex> {
  const response = await fetch(new URL(AUTOEQ_INDEX_PATH, baseUrl).href);
  if (!response.ok) throw new Error(`AutoEQ index unavailable (${response.status})`);
  return validateIndex(await response.json());
}

export async function fetchProfile(entry: AutoEqIndexEntry, baseUrl: string = document.baseURI): Promise<AutoEqProfile> {
  const response = await fetch(new URL(`data/autoeq/${entry.shard}`, baseUrl).href);
  if (!response.ok) throw new Error(`AutoEQ profile ${entry.id} unavailable (${response.status})`);
  const profile = validateProfile(await response.json());
  if (profile.id !== entry.id) throw new Error(`AutoEQ shard id mismatch for ${entry.id}`);
  return profile;
}
