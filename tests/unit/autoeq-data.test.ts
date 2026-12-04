import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseParametricEq, buildProfile, buildIndex } from '../../scripts/autoeq-lib.mjs';
import { validateIndex, validateProfile, profileToBands } from '../../src/eq/autoeq';

const DATA_DIR = join(process.cwd(), 'public', 'data', 'autoeq');

const SAMPLE = [
  'Preamp: -6.2 dB',
  'Filter 1: ON LSC Fc 105 Hz Gain 6.4 dB Q 0.70',
  'Filter 2: ON PK Fc 8800 Hz Gain 5.1 dB Q 1.42',
  'Filter 3: ON HSC Fc 10000 Hz Gain -2.1 dB Q 0.70',
].join('\n');

describe('AutoEq ParametricEQ parsing', () => {
  it('reads the preamp and each enabled filter type', () => {
    const parsed = parseParametricEq(SAMPLE);
    expect(parsed.preampDb).toBe(-6.2);
    expect(parsed.bands).toEqual([
      { type: 'lowshelf', frequencyHz: 105, gainDb: 6.4, q: 0.7 },
      { type: 'peaking', frequencyHz: 8800, gainDb: 5.1, q: 1.42 },
      { type: 'highshelf', frequencyHz: 10000, gainDb: -2.1, q: 0.7 },
    ]);
  });

  it('tolerates CRLF line endings and blank lines', () => {
    const parsed = parseParametricEq(SAMPLE.replace(/\n/g, '\r\n') + '\r\n\r\n');
    expect(parsed.bands).toHaveLength(3);
  });

  it('fails on a disabled or unsupported filter rather than dropping it', () => {
    expect(() => parseParametricEq(SAMPLE + '\nFilter 4: OFF PK Fc 100 Hz Gain 1 dB Q 1')).toThrow(/Unsupported|Unrecognised/);
    expect(() => parseParametricEq(SAMPLE + '\nFilter 4: ON LP Fc 100 Hz Gain 0 dB Q 0.7')).toThrow(/Unsupported/);
  });

  it('fails on a missing preamp, no filters, or out-of-range values', () => {
    expect(() => parseParametricEq('Filter 1: ON PK Fc 100 Hz Gain 1 dB Q 1')).toThrow(/Missing Preamp/);
    expect(() => parseParametricEq('Preamp: -1 dB')).toThrow(/No enabled filters/);
    expect(() => parseParametricEq('Preamp: -1 dB\nFilter 1: ON PK Fc 5 Hz Gain 1 dB Q 1')).toThrow(/Frequency/);
    expect(() => parseParametricEq('Preamp: -1 dB\nFilter 1: ON PK Fc 100 Hz Gain 30 dB Q 1')).toThrow(/Gain/);
    expect(() => parseParametricEq('Preamp: -1 dB\nFilter 1: ON PK Fc 100 Hz Gain 1 dB Q 20')).toThrow(/Q /);
  });

  it('builds a profile that passes the app validator', () => {
    const profile = buildProfile({ id: 'demo', name: 'Demo', source: 'tester' }, SAMPLE);
    expect(validateProfile(profile).bands).toHaveLength(3);
    expect(profile.attribution).toContain('tester');
  });
});

describe('bundled AutoEQ starter data', () => {
  const index = validateIndex(JSON.parse(readFileSync(join(DATA_DIR, 'index.json'), 'utf8')));
  const shards = readdirSync(DATA_DIR).filter((file) => file !== 'index.json' && file.endsWith('.json'));

  it('ships a starter set of 30 to 50 profiles', () => {
    expect(index.profiles.length).toBeGreaterThanOrEqual(30);
    expect(index.profiles.length).toBeLessThanOrEqual(50);
  });

  it('includes the headphones and earphones the starter set is meant to cover', () => {
    const names = index.profiles.map((profile) => profile.name);
    for (const expected of [
      'Sennheiser HD 600',
      'Sennheiser HD 650',
      'Sony WH-1000XM4',
      'Sony WH-1000XM5',
      'JBL Quantum 100',
      'Apple AirPods Pro 2',
      'Sony WF-1000XM5',
      'Moondrop Chu 2',
      'Moondrop Blessing 3',
      'KZ Castor (off-off-off-off)',
    ]) {
      expect(names).toContain(expected);
    }
  });

  it('has a unique id and an existing shard for every index entry', () => {
    const ids = index.profiles.map((profile) => profile.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(shards.length).toBe(index.profiles.length);
    for (const entry of index.profiles) {
      expect(existsSync(join(DATA_DIR, entry.shard))).toBe(true);
    }
  });

  it('keeps every shard valid, with a matching id and enabled bands', () => {
    for (const entry of index.profiles) {
      const profile = validateProfile(JSON.parse(readFileSync(join(DATA_DIR, entry.shard), 'utf8')));
      expect(profile.id).toBe(entry.id);
      expect(profile.bands.length).toBe(10);
      expect(profileToBands(profile)).toHaveLength(10);
      expect(profile.attribution).toMatch(/AutoEq \(MIT\)/);
    }
  });

  it('regenerates identically from the committed sources', () => {
    const manifest = JSON.parse(readFileSync(join(process.cwd(), 'scripts', 'autoeq-src', 'manifest.json'), 'utf8'));
    expect(buildIndex(manifest)).toEqual(JSON.parse(readFileSync(join(DATA_DIR, 'index.json'), 'utf8')));
    const first = manifest[0];
    const text = readFileSync(join(process.cwd(), 'scripts', 'autoeq-src', first.file), 'utf8');
    expect(buildProfile(first, text)).toEqual(JSON.parse(readFileSync(join(DATA_DIR, `${first.id}.json`), 'utf8')));
  });
});
