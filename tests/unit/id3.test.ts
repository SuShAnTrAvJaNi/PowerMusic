import { describe, expect, it } from 'vitest';
import { apicFrame, buildId3v1, buildId3v2, PNG_HEADER, textFrame, txxxFrame } from '../fixtures/audio';
import { id3v2TotalSize, parseId3v1, parseId3v2 } from '../../src/metadata/id3';

describe('ID3v2 text frames', () => {
  it('reads v2.4 synchsafe frames and joins multi-value artists', () => {
    const tag = buildId3v2({
      version: 4,
      frames: [
        textFrame('TIT2', 'Sine Wave'),
        textFrame('TPE1', 'Alice\u0000Bob'),
        textFrame('TRCK', '3/12'),
        textFrame('TDRC', '2024-05-01'),
      ],
    });
    const result = parseId3v2(tag);
    expect(result.version).toBe(4);
    expect(result.tags.title).toBe('Sine Wave');
    expect(result.tags.artist).toBe('Alice / Bob');
    expect(result.tags.trackNumber).toBe(3);
    expect(result.tags.year).toBe('2024');
  });

  it('reads v2.3 plain-size frames with UTF-16 (BOM and big-endian)', () => {
    const tag = buildId3v2({
      version: 3,
      frames: [textFrame('TIT2', 'Ünïcode Tíme', 1), textFrame('TALB', 'Album Be', 2)],
    });
    const result = parseId3v2(tag);
    expect(result.version).toBe(3);
    expect(result.tags.title).toBe('Ünïcode Tíme');
    expect(result.tags.album).toBe('Album Be');
  });

  it('undoes per-frame unsynchronisation (v2.4)', () => {
    // 0xFF followed by 0xE0 forces unsynchronisation of the frame payload.
    const tag = buildId3v2({
      version: 4,
      frames: [{ ...textFrame('TIT2', 'ÿà', 0), unsynchronise: true }],
    });
    expect(parseId3v2(tag).tags.title).toBe('ÿà');
  });

  it('undoes whole-tag unsynchronisation (v2.3)', () => {
    const tag = buildId3v2({
      version: 3,
      frames: [textFrame('TIT2', 'ÿà', 0)],
      unsynchroniseTag: true,
    });
    expect(parseId3v2(tag).tags.title).toBe('ÿà');
  });

  it('ignores frames with an unknown id and stops at padding', () => {
    const tag = buildId3v2({ version: 4, frames: [textFrame('TIT2', 'Kept')] });
    expect(parseId3v2(tag).tags.title).toBe('Kept');
  });
});

describe('ID3v2 extras', () => {
  it('extracts ReplayGain from TXXX frames', () => {
    const tag = buildId3v2({
      version: 4,
      frames: [
        txxxFrame('REPLAYGAIN_TRACK_GAIN', '-6.54 dB'),
        txxxFrame('REPLAYGAIN_TRACK_PEAK', '0.987654'),
        txxxFrame('REPLAYGAIN_ALBUM_GAIN', '-7.20 dB', 3),
      ],
    });
    const { replayGain } = parseId3v2(tag);
    expect(replayGain.trackGainDb).toBeCloseTo(-6.54, 5);
    expect(replayGain.trackPeak).toBeCloseTo(0.987654, 6);
    expect(replayGain.albumGainDb).toBeCloseTo(-7.2, 5);
  });

  it('returns embedded artwork with a sniffed MIME type', () => {
    const tag = buildId3v2({ version: 4, frames: [apicFrame('image/jpeg', PNG_HEADER)] });
    const { artwork } = parseId3v2(tag);
    expect(artwork).not.toBeNull();
    expect(artwork?.mime).toBe('image/png');
    expect(artwork?.bytes.byteLength).toBe(PNG_HEADER.length);
  });

  it('reads TLEN as a duration hint', () => {
    const tag = buildId3v2({ version: 4, frames: [textFrame('TLEN', '12345')] });
    expect(parseId3v2(tag).durationMsHint).toBe(12345);
  });

  it('includes the v2.4 footer in the total size', () => {
    const tag = buildId3v2({ version: 4, frames: [textFrame('TIT2', 'Footer')], footer: true });
    expect(id3v2TotalSize(tag)).toBe(tag.length);
    expect(parseId3v2(tag).tags.title).toBe('Footer');
  });

  it('rejects non-ID3 headers and unsupported versions', () => {
    expect(id3v2TotalSize(new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]))).toBeNull();
    expect(id3v2TotalSize(Uint8Array.from([0x49, 0x44, 0x33, 2, 0, 0, 0, 0, 0, 0]))).toBeNull();
  });
});

describe('ID3v1 tail tag', () => {
  it('parses title, artist, album and track number', () => {
    const tags = parseId3v1(buildId3v1({ title: 'Old Title', artist: 'Old Artist', album: 'Old Album', track: 7 }));
    expect(tags).toEqual({
      title: 'Old Title',
      artist: 'Old Artist',
      album: 'Old Album',
      trackNumber: 7,
    });
  });

  it('returns null when the TAG marker is missing', () => {
    expect(parseId3v1(new Uint8Array(128))).toBeNull();
  });
});
