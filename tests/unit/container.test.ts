import { describe, expect, it } from 'vitest';
import { apicFrame, buildFlac, buildMp3, PNG_HEADER, textFrame, txxxFrame } from '../fixtures/audio';
import { detectFormat, parseAudioFile, parseMp3FrameHeader } from '../../src/metadata/container';
import { fileByteSource } from '../../src/metadata/source';

async function parseBytes(bytes: Uint8Array) {
  const copy = Uint8Array.from(bytes); // ArrayBuffer-backed, accepted by Blob
  return parseAudioFile(fileByteSource(new Blob([copy])));
}

describe('format detection', () => {
  it('recognises common containers by magic bytes', () => {
    const bytes = (...values: number[]) => Uint8Array.from(values);
    const ascii = (text: string) => Array.from(text, (c) => c.charCodeAt(0));
    expect(detectFormat(bytes(...ascii('fLaC')))).toBe('flac');
    expect(detectFormat(bytes(...ascii('ID3\u0004')))).toBe('mp3');
    expect(detectFormat(bytes(0xff, 0xfb, 0x90, 0x64))).toBe('mp3');
    expect(detectFormat(bytes(...ascii('OggS')))).toBe('ogg');
    expect(detectFormat(bytes(...ascii('RIFF....WAVE')))).toBe('wav');
    expect(detectFormat(bytes(0, 0, 0, 0, ...ascii('ftypM4A ')))).toBe('mp4');
    expect(detectFormat(bytes(1, 2, 3, 4))).toBe('unknown');
  });
});

describe('MP3 frame header', () => {
  it('decodes MPEG-1 Layer III 128 kbps 44.1 kHz joint stereo', () => {
    const header = parseMp3FrameHeader(Uint8Array.from([0xff, 0xfb, 0x90, 0x64]));
    expect(header).toEqual({
      sampleRate: 44100,
      channels: 2,
      bitrateKbps: 128,
      samplesPerFrame: 1152,
      frameLength: 417,
      sideInfoBytes: 32,
      crcBytes: 0,
    });
  });

  it('rejects headers that are not Layer III', () => {
    expect(parseMp3FrameHeader(Uint8Array.from([0xff, 0xfd, 0x90, 0x64]))).toBeNull();
  });
});

describe('MP3 duration and tags', () => {
  it('uses the Xing frame count for an exact duration', async () => {
    const metadata = await parseBytes(buildMp3({ frames: 400, xingFrames: 400 }));
    expect(metadata.audio.format).toBe('mp3');
    expect(metadata.audio.sampleRate).toBe(44100);
    expect(metadata.audio.channels).toBe(2);
    expect(metadata.audio.durationSource).toBe('xing');
    expect(metadata.audio.durationSec).toBeCloseTo((400 * 1152) / 44100, 6);
  });

  it('estimates a CBR duration from bitrate when there is no Xing header', async () => {
    const metadata = await parseBytes(buildMp3({ frames: 100 }));
    expect(metadata.audio.durationSource).toBe('bitrate-estimate');
    expect(metadata.audio.durationSec).toBeCloseTo((100 * 417 * 8) / 128000, 6);
  });

  it('prefers ID3v2 values over ID3v1 and keeps the v1 fallback for missing fields', async () => {
    const metadata = await parseBytes(
      buildMp3({
        frames: 10,
        id3: {
          version: 4,
          frames: [
            textFrame('TIT2', 'Real Title'),
            txxxFrame('REPLAYGAIN_TRACK_GAIN', '-3.00 dB'),
            apicFrame('image/png', PNG_HEADER),
          ],
        },
        id3v1: { title: 'Old', artist: 'Old Artist', album: 'Old Album', track: 4 },
      }),
    );
    expect(metadata.tags.title).toBe('Real Title');
    expect(metadata.tags.artist).toBe('Old Artist');
    expect(metadata.tags.album).toBe('Old Album');
    expect(metadata.tags.trackNumber).toBe(4);
    expect(metadata.replayGain.trackGainDb).toBeCloseTo(-3, 5);
    expect(metadata.artwork?.mime).toBe('image/png');
  });

  it('falls back to the TLEN hint when no audio frame is present', async () => {
    const metadata = await parseBytes(
      buildMp3({ frames: 0, id3: { version: 4, frames: [textFrame('TLEN', '12345')] } }),
    );
    expect(metadata.audio.sampleRate).toBeNull();
    expect(metadata.audio.durationSource).toBe('tag');
    expect(metadata.audio.durationSec).toBeCloseTo(12.345, 6);
  });
});

describe('FLAC', () => {
  it('reads STREAMINFO, Vorbis comments, ReplayGain and artwork', async () => {
    const metadata = await parseBytes(
      buildFlac({
        sampleRate: 44100,
        channels: 2,
        bitsPerSample: 16,
        totalSamples: 441000,
        comments: [
          'TITLE=Chirp',
          'ARTIST=Test Artist',
          'ALBUM=Test Album',
          'TRACKNUMBER=2',
          'DATE=2019-01-01',
          'REPLAYGAIN_ALBUM_GAIN=-7.20 dB',
          'REPLAYGAIN_ALBUM_PEAK=0.95',
        ],
        picture: { type: 3, mime: 'image/png', data: PNG_HEADER },
      }),
    );
    expect(metadata.audio).toEqual({
      format: 'flac',
      sampleRate: 44100,
      channels: 2,
      bitDepth: 16,
      durationSec: 10,
      durationSource: 'streaminfo',
    });
    expect(metadata.tags.title).toBe('Chirp');
    expect(metadata.tags.artist).toBe('Test Artist');
    expect(metadata.tags.trackNumber).toBe(2);
    expect(metadata.tags.year).toBe('2019');
    expect(metadata.replayGain.albumGainDb).toBeCloseTo(-7.2, 5);
    expect(metadata.replayGain.albumPeak).toBeCloseTo(0.95, 5);
    expect(metadata.artwork?.mime).toBe('image/png');
  });

  it('returns partial metadata for a truncated file instead of throwing', async () => {
    const full = buildFlac({ sampleRate: 48000, channels: 1, bitsPerSample: 24, totalSamples: 48000, comments: ['TITLE=Cut'] });
    const metadata = await parseBytes(full.slice(0, 30));
    expect(metadata.audio.format).toBe('flac');
    expect(metadata.audio.durationSec).toBeNull();
  });
});

describe('unrecognised input', () => {
  it('reports unknown formats without throwing', async () => {
    const metadata = await parseBytes(Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]));
    expect(metadata.audio.format).toBe('unknown');
    expect(metadata.audio.durationSec).toBeNull();
    expect(metadata.artwork).toBeNull();
  });
});
