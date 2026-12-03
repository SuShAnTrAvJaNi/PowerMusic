import { describe, expect, it } from 'vitest';
import { exportApo, parseApo } from '../../src/eq/apo';
import { integratedLoudnessLufs, truePeakDbfs } from '../../src/audio/loudness';
import { contextForPlayback, soundCheckGainDb } from '../../src/audio/sound-check';
import { APPLE_EQ_Q, APPLE_PRESETS, applePresetBands, applePresetById } from '../../src/dsp/apple-presets';
import { classifyOutput, resolveBinding } from '../../src/audio/routing';
import { type PresetBinding } from '../../src/eq/types';
import { validateIndex, validateProfile, profileToBands, AUTOEQ_INDEX_SCHEMA } from '../../src/eq/autoeq';

const SR = 48000;

describe('Equalizer APO text format', () => {
  const sample = [
    'Preamp: -6.2 dB',
    'Filter 1: ON PK Fc 105 Hz Gain -2.3 dB Q 0.7',
    'Filter 2: ON LSC Fc 80 Hz Gain 4.1 dB Q 0.71',
    'Filter 3: OFF HP Fc 30 Hz Q 0.5',
    'Filter 4: ON PK Fc 99999 Hz Gain 40 dB Q 0.5',
  ].join('\n');

  it('parses preamp, filter types, states and values', () => {
    const result = parseApo(sample);
    expect(result.preampDb).toBeCloseTo(-6.2, 6);
    expect(result.bands).toHaveLength(4);
    expect(result.bands[0]).toMatchObject({ type: 'peaking', enabled: true, frequencyHz: 105, gainDb: -2.3, q: 0.7 });
    expect(result.bands[1]).toMatchObject({ type: 'lowshelf', frequencyHz: 80, gainDb: 4.1 });
    expect(result.bands[2]).toMatchObject({ type: 'highpass', enabled: false, frequencyHz: 30 });
  });

  it('clamps out-of-range values and reports each clamp', () => {
    const result = parseApo(sample);
    expect(result.bands[3]).toMatchObject({ frequencyHz: 24000, gainDb: 15 });
    expect(result.warnings.some((warning) => warning.includes('clamped'))).toBe(true);
  });

  it('round-trips through export and parse', () => {
    const parsed = parseApo(sample);
    const exported = exportApo({ preampDb: parsed.preampDb, bands: parsed.bands });
    const again = parseApo(exported.text);
    expect(again.preampDb).toBeCloseTo(parsed.preampDb, 1);
    again.bands.forEach((band, index) => {
      const original = parsed.bands[index]!;
      expect(band.type).toBe(original.type);
      expect(band.enabled).toBe(original.enabled);
      expect(band.frequencyHz).toBeCloseTo(original.frequencyHz, 0);
      expect(band.gainDb).toBeCloseTo(original.gainDb, 1);
    });
  });

  it('parses Channel lines and applies them to the Filter lines beneath', () => {
    const text = [
      'Preamp: -2 dB',
      'Channel: L',
      'Filter 1: ON PK Fc 500 Hz Gain 3 dB Q 1',
      'Channel: R',
      'Filter 2: ON LP Fc 8000 Hz Q 0.7',
      'Channel: ALL',
      'Filter 3: ON HP Fc 40 Hz Q 0.5',
      'Channel: L R',
      'Filter 4: ON PK Fc 2000 Hz Gain -1 dB Q 2',
    ].join('\n');
    const result = parseApo(text);
    expect(result.bands.map((band) => band.routing)).toEqual(['left', 'right', 'stereo', 'stereo']);
    expect(result.bands[1]?.type).toBe('lowpass');
    expect(result.warnings).toEqual([]);
  });

  it('skips filters on non-stereo channel positions with a warning', () => {
    const result = parseApo('Channel: C\nFilter 1: ON PK Fc 1000 Hz Gain 2 dB Q 1\n');
    expect(result.bands).toHaveLength(0);
    expect(result.warnings.some((warning) => warning.includes('unsupported'))).toBe(true);
  });

  it('exports per-channel bands with Channel lines and round-trips them', () => {
    const bands = [
      { enabled: true, type: 'peaking' as const, frequencyHz: 1000, gainDb: 2, q: 1, routing: 'left' as const },
      { enabled: true, type: 'peaking' as const, frequencyHz: 3000, gainDb: -2, q: 1, routing: 'left' as const },
      { enabled: true, type: 'highpass' as const, frequencyHz: 50, gainDb: 0, q: 0.5, routing: 'stereo' as const },
      { enabled: false, type: 'peaking' as const, frequencyHz: 200, gainDb: 1, q: 1, routing: 'right' as const },
    ];
    const exported = exportApo({ preampDb: -1, bands });
    expect(exported.text).toContain('Channel: L\nFilter 1');
    expect(exported.text.match(/Channel: L/g)).toHaveLength(1);
    expect(exported.text).toContain('Channel: ALL\nFilter 3');
    expect(exported.text).toContain('Channel: R\nFilter 4');
    const again = parseApo(exported.text);
    expect(again.bands.map((band) => band.routing)).toEqual(['left', 'left', 'stereo', 'right']);
    expect(again.bands[3]?.enabled).toBe(false);
    expect(again.warnings).toEqual([]);
  });
});

describe('AutoEQ schemas', () => {
  it('accepts a valid empty index and rejects a wrong schema', () => {
    expect(validateIndex({ schema: AUTOEQ_INDEX_SCHEMA, attribution: 'x', profiles: [] }).profiles).toEqual([]);
    expect(() => validateIndex({ schema: 'other' })).toThrow();
  });

  it('converts a profile into stereo DSP bands', () => {
    const profile = validateProfile({
      schema: 'powermusic.autoeq.v1',
      id: 'p1',
      name: 'Test',
      source: 'test',
      attribution: 'test',
      preampDb: -3,
      bands: [{ type: 'lowshelf', frequencyHz: 105, gainDb: 2, q: 0.7 }],
    });
    const bands = profileToBands(profile);
    expect(bands[0]).toMatchObject({ type: 'lowshelf', enabled: true, routing: 'stereo' });
  });
});

describe('Apple Music presets', () => {
  it('implements the 22 table rows from the blueprint', () => {
    expect(APPLE_PRESETS).toHaveLength(22);
    expect(new Set(APPLE_PRESETS.map((preset) => preset.id)).size).toBe(22);
    for (const preset of APPLE_PRESETS) {
      expect(preset.gainsDb).toHaveLength(10);
      for (const gain of preset.gainsDb) expect(Math.abs(gain)).toBeLessThanOrEqual(15);
    }
  });

  it('builds ten peaking bands at Q = sqrt(2) on the Apple frequency grid', () => {
    const bands = applePresetBands(applePresetById('flat')!);
    expect(bands.map((band) => band.frequencyHz)).toEqual([32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]);
    expect(bands.every((band) => band.q === APPLE_EQ_Q)).toBe(true);
  });

  it('attaches the Late Night real-time compressor profile', () => {
    expect(applePresetById('late-night')?.compressor).toMatchObject({
      thresholdDb: -28,
      ratio: 3.5,
      attackMs: 8,
      releaseMs: 180,
      makeupDb: 6.5,
    });
  });
});

describe('output classification and binding priority', () => {
  it('classifies common output labels', () => {
    expect(classifyOutput('AirPods Pro')).toBe('bluetooth');
    expect(classifyOutput('Built-in Speakers')).toBe('speaker');
    expect(classifyOutput('Headphones')).toBe('wired');
    expect(classifyOutput('USB DAC')).toBe('usb-dac');
    expect(classifyOutput('Living room TV')).toBe('other');
  });

  it('prefers song, then device, then category bindings', () => {
    const bindings: PresetBinding[] = [
      { key: 'category:bluetooth', scope: 'category', targetKey: 'bluetooth', presetId: 'cat' },
      { key: 'device:dev1', scope: 'device', targetKey: 'dev1', presetId: 'dev' },
      { key: 'song:t1', scope: 'song', targetKey: 't1', presetId: 'song' },
    ];
    const context = { trackId: 't1', deviceKey: 'dev1', category: 'bluetooth' as const };
    expect(resolveBinding(bindings, context)?.presetId).toBe('song');
    expect(resolveBinding(bindings, { ...context, trackId: 'other' })?.presetId).toBe('dev');
    expect(resolveBinding(bindings, { ...context, trackId: 'other', deviceKey: 'dev2' })?.presetId).toBe('cat');
    expect(resolveBinding([], context)).toBeUndefined();
  });
});

describe('loudness and Sound Check', () => {
  function sine(amplitude: number, seconds: number): Float32Array {
    const out = new Float32Array(Math.round(SR * seconds));
    for (let i = 0; i < out.length; i++) out[i] = amplitude * Math.sin((2 * Math.PI * 1000 * i) / SR);
    return out;
  }

  it('reports a 6 dB step for a doubling of amplitude', () => {
    const quiet = integratedLoudnessLufs([sine(0.1, 3), sine(0.1, 3)], SR);
    const loud = integratedLoudnessLufs([sine(0.2, 3), sine(0.2, 3)], SR);
    expect(loud - quiet).toBeCloseTo(6.02, 1);
  });

  it('returns -Infinity for silence', () => {
    const silent = new Float32Array(SR * 2);
    expect(integratedLoudnessLufs([silent, silent], SR)).toBe(-Infinity);
    expect(truePeakDbfs([silent])).toBe(-Infinity);
  });

  it('measures true peak of a half-scale sine near -6 dBFS', () => {
    expect(truePeakDbfs([sine(0.5, 0.1)])).toBeCloseTo(-6.02, 0);
  });

  it('targets -16 LUFS and applies the true-peak guard', () => {
    expect(soundCheckGainDb({ context: 'track', measuredLufs: -20, truePeakDb: -10 })).toBeCloseTo(4, 6);
    expect(soundCheckGainDb({ context: 'track', measuredLufs: -22, truePeakDb: -2 })).toBeCloseTo(1, 6);
    expect(soundCheckGainDb({ context: 'album', measuredLufs: -60, truePeakDb: -30 })).toBe(24);
  });

  it('falls back to ReplayGain 2.0 with its -18 LUFS reference when no measurement exists', () => {
    expect(soundCheckGainDb({ context: 'track', measuredLufs: Number.NaN, truePeakDb: -6, replayGainDb: -4 })).toBeCloseTo(-2, 6);
  });

  it('uses album gain only for sequential album playback', () => {
    expect(contextForPlayback(true)).toBe('album');
    expect(contextForPlayback(false)).toBe('track');
  });
});
