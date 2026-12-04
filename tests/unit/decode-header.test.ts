import { describe, expect, it } from 'vitest';
import { parseSourceHeader, readSourceHeader } from '../../src/audio/decode';

// Builds a FLAC stream start: "fLaC", a last-block STREAMINFO header, and STREAMINFO with the
// given sample rate, channel count and bit depth packed the way the FLAC spec lays them out.
function flacHeader(sampleRate: number, channels: number, bitDepth: number): Uint8Array {
  const bytes = new Uint8Array(42);
  bytes.set([0x66, 0x4c, 0x61, 0x43], 0); // "fLaC"
  bytes[4] = 0x80; // last-metadata-block flag, block type 0 (STREAMINFO)
  bytes[7] = 34; // STREAMINFO length
  // bytes 8..17: block and frame sizes, left zeroed for the fixture.
  const packed = (sampleRate << 4) | ((channels - 1) << 1) | ((bitDepth - 1) >> 4);
  bytes[18] = (packed >>> 16) & 0xff;
  bytes[19] = (packed >>> 8) & 0xff;
  bytes[20] = packed & 0xff;
  bytes[21] = ((bitDepth - 1) & 0x0f) << 4;
  return bytes;
}

function ascii(text: string): number[] {
  return Array.from(text, (char) => char.charCodeAt(0));
}

function u32(value: number): number[] {
  return [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff];
}

function u16(value: number): number[] {
  return [value & 0xff, (value >>> 8) & 0xff];
}

function chunk(id: string, body: number[]): number[] {
  const padded = body.length % 2 === 1 ? [...body, 0] : body;
  return [...ascii(id), ...u32(body.length), ...padded];
}

function fmtBody(format: number, channels: number, sampleRate: number, bitDepth: number): number[] {
  const blockAlign = (channels * bitDepth) / 8;
  return [
    ...u16(format),
    ...u16(channels),
    ...u32(sampleRate),
    ...u32(sampleRate * blockAlign),
    ...u16(blockAlign),
    ...u16(bitDepth),
  ];
}

function wav(chunks: number[][]): Uint8Array {
  const body = chunks.flat();
  return new Uint8Array([...ascii('RIFF'), ...u32(4 + body.length), ...ascii('WAVE'), ...body]);
}

describe('FLAC STREAMINFO parsing', () => {
  it.each([
    [44100, 2, 16],
    [48000, 2, 24],
    [96000, 1, 24],
    [192000, 2, 32],
  ])('reads %i Hz, %i ch, %i-bit', (sampleRate, channels, bitDepth) => {
    expect(parseSourceHeader(flacHeader(sampleRate, channels, bitDepth))).toEqual({
      format: 'flac',
      sampleRate,
      channels,
      bitDepth,
    });
  });

  it('rejects a STREAMINFO that is cut short', () => {
    expect(parseSourceHeader(flacHeader(44100, 2, 16).slice(0, 20))).toBeNull();
  });

  it('rejects a zeroed sample rate', () => {
    expect(parseSourceHeader(flacHeader(0, 2, 16))).toBeNull();
  });
});

describe('WAV fmt parsing', () => {
  it('reads a canonical PCM header', () => {
    const bytes = wav([chunk('fmt ', fmtBody(1, 2, 44100, 16)), chunk('data', [0, 0, 0, 0])]);
    expect(parseSourceHeader(bytes)).toEqual({ format: 'wav', sampleRate: 44100, channels: 2, bitDepth: 16 });
  });

  it('finds fmt after an odd-sized LIST chunk that needs padding', () => {
    const bytes = wav([
      chunk('LIST', [1, 2, 3]),
      chunk('fmt ', fmtBody(3, 1, 48000, 32)),
      chunk('data', [0, 0, 0, 0]),
    ]);
    expect(parseSourceHeader(bytes)).toEqual({ format: 'wav', sampleRate: 48000, channels: 1, bitDepth: 32 });
  });

  it('returns null when the file has no fmt chunk', () => {
    expect(parseSourceHeader(wav([chunk('data', [0, 0])]))).toBeNull();
  });

  it('returns null when fmt is truncated', () => {
    const bytes = wav([chunk('fmt ', fmtBody(1, 2, 44100, 16))]);
    expect(parseSourceHeader(bytes.slice(0, bytes.length - 6))).toBeNull();
  });

  it('returns null for a RIFF file that is not WAVE', () => {
    const bytes = new Uint8Array([...ascii('RIFF'), ...u32(4), ...ascii('AVI '), 0, 0, 0, 0]);
    expect(parseSourceHeader(bytes)).toBeNull();
  });
});

describe('unrecognised formats', () => {
  it('does not guess MP3 or AAC headers', () => {
    const mp3Frame = new Uint8Array([0xff, 0xfb, 0x90, 0x64, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(parseSourceHeader(mp3Frame)).toBeNull();
    expect(parseSourceHeader(new Uint8Array([0, 0, 0, 0, 0x66, 0x74, 0x79, 0x70]))).toBeNull();
  });

  it('returns null for empty input', () => {
    expect(parseSourceHeader(new Uint8Array(0))).toBeNull();
  });
});

describe('readSourceHeader', () => {
  it('reads the header from a blob without needing the full file', async () => {
    const blob = new Blob([flacHeader(48000, 2, 24) as BlobPart]);
    await expect(readSourceHeader(blob)).resolves.toEqual({ format: 'flac', sampleRate: 48000, channels: 2, bitDepth: 24 });
  });
});
