// Type declarations for autoeq-lib.mjs, so TypeScript callers (tests) can import it.
export interface AutoEqSourceEntry {
  id: string;
  name: string;
  source: string;
  path?: string;
  file?: string;
}

export interface ParsedParametricEq {
  preampDb: number;
  bands: { type: 'peaking' | 'lowshelf' | 'highshelf'; frequencyHz: number; gainDb: number; q: number }[];
}

export const AUTOEQ_INDEX_SCHEMA: 'powermusic.autoeq-index.v1';
export const AUTOEQ_PROFILE_SCHEMA: 'powermusic.autoeq.v1';
export const AUTOEQ_INDEX_ATTRIBUTION: string;
export function parseParametricEq(text: string): ParsedParametricEq;
export interface BuiltProfile {
  schema: 'powermusic.autoeq.v1';
  id: string;
  name: string;
  source: string;
  attribution: string;
  preampDb: number;
  bands: ParsedParametricEq['bands'];
}
export interface BuiltIndex {
  schema: 'powermusic.autoeq-index.v1';
  attribution: string;
  profiles: { id: string; name: string; source: string; shard: string }[];
}
export function buildProfile(entry: { id: string; name: string; source: string }, text: string): BuiltProfile;
export function buildIndex(entries: readonly AutoEqSourceEntry[]): BuiltIndex;
