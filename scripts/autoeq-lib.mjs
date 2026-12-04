// Converts AutoEq Equalizer APO "ParametricEQ.txt" files into PowerMusic AutoEQ profiles.
// Parsing is strict: any line that is not a recognised preamp or enabled filter fails the build,
// so a malformed upstream file can never produce silently wrong correction.

export const AUTOEQ_INDEX_SCHEMA = 'powermusic.autoeq-index.v1';
export const AUTOEQ_PROFILE_SCHEMA = 'powermusic.autoeq.v1';
export const AUTOEQ_INDEX_ATTRIBUTION =
  'Correction profiles from AutoEq (github.com/jaakkopasanen/AutoEq, MIT licence). Measurements are credited per profile.';

const TYPE_MAP = { PK: 'peaking', LSC: 'lowshelf', HSC: 'highshelf' };
const PREAMP = /^Preamp:\s*(-?\d+(?:\.\d+)?)\s*dB$/;
const FILTER = /^Filter\s+\d+:\s+ON\s+(PK|LSC|HSC)\s+Fc\s+(\d+(?:\.\d+)?)\s*Hz\s+Gain\s+(-?\d+(?:\.\d+)?)\s*dB\s+Q\s+(\d+(?:\.\d+)?)$/;

export function parseParametricEq(text) {
  let preampDb = null;
  const bands = [];
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.length > 0);
  for (const line of lines) {
    const preamp = line.match(PREAMP);
    if (preamp) {
      if (preampDb !== null) throw new Error('Duplicate Preamp line');
      preampDb = Number(preamp[1]);
      continue;
    }
    const filter = line.match(FILTER);
    if (filter) {
      bands.push({
        type: TYPE_MAP[filter[1]],
        frequencyHz: Number(filter[2]),
        gainDb: Number(filter[3]),
        q: Number(filter[4]),
      });
      continue;
    }
    if (line.startsWith('Filter')) {
      throw new Error(`Unsupported filter line: ${line}`);
    }
    throw new Error(`Unrecognised line: ${line}`);
  }
  if (preampDb === null) throw new Error('Missing Preamp line');
  if (bands.length === 0) throw new Error('No enabled filters');
  for (const band of bands) {
    if (band.frequencyHz < 20 || band.frequencyHz > 20000) throw new Error(`Frequency out of range: ${band.frequencyHz}`);
    if (Math.abs(band.gainDb) > 24) throw new Error(`Gain out of range: ${band.gainDb}`);
    if (band.q < 0.1 || band.q > 12) throw new Error(`Q out of range: ${band.q}`);
  }
  return { preampDb, bands };
}

export function buildProfile(entry, text) {
  const parsed = parseParametricEq(text);
  return {
    schema: AUTOEQ_PROFILE_SCHEMA,
    id: entry.id,
    name: entry.name,
    source: entry.source,
    attribution: `AutoEq (MIT) · measurements by ${entry.source}`,
    preampDb: parsed.preampDb,
    bands: parsed.bands,
  };
}

export function buildIndex(entries) {
  return {
    schema: AUTOEQ_INDEX_SCHEMA,
    attribution: AUTOEQ_INDEX_ATTRIBUTION,
    profiles: entries.map((entry) => ({
      id: entry.id,
      name: entry.name,
      source: entry.source,
      shard: `${entry.id}.json`,
    })),
  };
}
