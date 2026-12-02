// Synthetic audio and ID3 builders for tests. They produce structurally valid containers with
// silent or empty payloads, so tests never depend on third-party audio files.

export type TextEncodingId = 0 | 1 | 2 | 3;

export interface FrameSpec {
  id: string;
  data: number[];
  unsynchronise?: boolean;
}

export const PNG_HEADER = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0];

export function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export function u16be(value: number): Uint8Array {
  return Uint8Array.from([(value >>> 8) & 0xff, value & 0xff]);
}

export function u32be(value: number): Uint8Array {
  return Uint8Array.from([(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]);
}

export function u32le(value: number): Uint8Array {
  return Uint8Array.from([value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff]);
}

export function synchsafe(value: number): number[] {
  return [(value >>> 21) & 0x7f, (value >>> 14) & 0x7f, (value >>> 7) & 0x7f, value & 0x7f];
}

export function encodeText(text: string, encoding: TextEncodingId): number[] {
  switch (encoding) {
    case 0:
      return Array.from(text, (char) => char.charCodeAt(0) & 0xff);
    case 1: {
      const out = [0xff, 0xfe];
      for (let i = 0; i < text.length; i++) {
        const unit = text.charCodeAt(i);
        out.push(unit & 0xff, unit >>> 8);
      }
      return out;
    }
    case 2: {
      const out: number[] = [];
      for (let i = 0; i < text.length; i++) {
        const unit = text.charCodeAt(i);
        out.push(unit >>> 8, unit & 0xff);
      }
      return out;
    }
    case 3:
      return Array.from(new TextEncoder().encode(text));
  }
}

// ID3 unsynchronisation: insert 0x00 after any 0xFF that precedes 0x00 or a byte >= 0xE0.
export function unsynchronise(bytes: number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i] ?? 0;
    out.push(byte);
    if (byte === 0xff) {
      const next = bytes[i + 1];
      if (next === undefined || next === 0 || next >= 0xe0) out.push(0);
    }
  }
  return out;
}

export function textFrame(id: string, text: string, encoding: TextEncodingId = 3): FrameSpec {
  return { id, data: [encoding, ...encodeText(text, encoding)] };
}

export function txxxFrame(description: string, value: string, encoding: TextEncodingId = 3): FrameSpec {
  const terminator = encoding === 1 || encoding === 2 ? [0, 0] : [0];
  return {
    id: 'TXXX',
    data: [encoding, ...encodeText(description, encoding), ...terminator, ...encodeText(value, encoding)],
  };
}

export function apicFrame(mime: string, picture: readonly number[], encoding: TextEncodingId = 0): FrameSpec {
  const mimeBytes = Array.from(mime, (char) => char.charCodeAt(0) & 0xff);
  // encoding, MIME (NUL-terminated), picture type 3 (front cover), empty description (NUL), picture
  return {
    id: 'APIC',
    data: [encoding, ...mimeBytes, 0, 3, 0, ...picture],
  };
}

function frameBytes(frame: FrameSpec, version: 3 | 4): number[] {
  let data = frame.data;
  let formatFlags = 0;
  if (frame.unsynchronise && version === 4) {
    data = unsynchronise(data);
    formatFlags |= 0x02;
  }
  const size = version === 4 ? synchsafe(data.length) : Array.from(u32be(data.length));
  return [...Array.from(frame.id, (c) => c.charCodeAt(0)), ...size, 0, formatFlags, ...data];
}

export interface Id3v2Options {
  version: 3 | 4;
  frames: FrameSpec[];
  // ID3v2.3 whole-tag unsynchronisation (header flag 0x80).
  unsynchroniseTag?: boolean;
  footer?: boolean;
}

export function buildId3v2(options: Id3v2Options): Uint8Array {
  const version = options.version;
  let body = options.frames.flatMap((frame) => frameBytes(frame, version));
  let flags = 0;
  if (options.unsynchroniseTag && version === 3) {
    body = unsynchronise(body);
    flags |= 0x80;
  }
  const footer = version === 4 && options.footer === true;
  if (footer) flags |= 0x10;
  const size = synchsafe(body.length);
  const header = [0x49, 0x44, 0x33, version, 0, flags, ...size];
  const footerBytes = footer ? [0x33, 0x44, 0x49, version, 0, flags, ...size] : [];
  return Uint8Array.from([...header, ...body, ...footerBytes]);
}

export function buildId3v1(fields: { title?: string; artist?: string; album?: string; track?: number }): Uint8Array {
  const tag = new Uint8Array(128);
  tag.set(new TextEncoder().encode('TAG'), 0);
  const write = (text: string | undefined, start: number, length: number): void => {
    if (!text) return;
    const bytes = Array.from(text, (char) => char.charCodeAt(0) & 0xff).slice(0, length);
    tag.set(bytes, start);
  };
  write(fields.title, 3, 30);
  write(fields.artist, 33, 30);
  write(fields.album, 63, 30);
  if (fields.track !== undefined) {
    tag[125] = 0;
    tag[126] = fields.track;
  }
  return tag;
}

export interface Mp3Options {
  frames: number;
  id3?: { version: 3 | 4; frames: FrameSpec[]; footer?: boolean };
  xingFrames?: number;
  id3v1?: { title?: string; artist?: string; album?: string; track?: number };
}

// MPEG-1 Layer III, 128 kbps, 44.1 kHz, joint stereo, no CRC, no padding: 417-byte frames.
const MP3_FRAME_LENGTH = 417;
const MP3_FRAME_HEADER = [0xff, 0xfb, 0x90, 0x64];

function mpegFrame(xingFrames?: number): Uint8Array {
  const frame = new Uint8Array(MP3_FRAME_LENGTH);
  frame.set(MP3_FRAME_HEADER, 0);
  if (xingFrames !== undefined) {
    // Stereo MPEG-1 side information is 32 bytes, so the Xing tag starts at 4 + 32.
    const at = 4 + 32;
    frame.set(new TextEncoder().encode('Xing'), at);
    frame.set(u32be(1), at + 4); // flags: frame count present
    frame.set(u32be(xingFrames), at + 8);
  }
  return frame;
}

export function buildMp3(options: Mp3Options): Uint8Array {
  const parts: Uint8Array[] = [];
  if (options.id3) {
    parts.push(buildId3v2({ version: options.id3.version, frames: options.id3.frames, footer: options.id3.footer }));
  }
  for (let i = 0; i < options.frames; i++) {
    parts.push(mpegFrame(i === 0 ? options.xingFrames : undefined));
  }
  if (options.id3v1) parts.push(buildId3v1(options.id3v1));
  return concatBytes(parts);
}

function blockHeader(type: number, last: boolean, length: number): Uint8Array {
  return Uint8Array.from([(last ? 0x80 : 0) | type, (length >>> 16) & 0xff, (length >>> 8) & 0xff, length & 0xff]);
}

function streamInfo(sampleRate: number, channels: number, bitsPerSample: number, totalSamples: number): Uint8Array {
  const out = new Uint8Array(34);
  out.set(u16be(4096), 0); // min block size
  out.set(u16be(4096), 2); // max block size
  // bytes 4..9: min/max frame size left at 0 (unknown)
  const packed =
    (BigInt(sampleRate) << 44n) |
    (BigInt(channels - 1) << 41n) |
    (BigInt(bitsPerSample - 1) << 36n) |
    BigInt(totalSamples);
  for (let i = 0; i < 8; i++) {
    out[10 + i] = Number((packed >> BigInt(56 - 8 * i)) & 0xffn);
  }
  // bytes 18..33: MD5 signature left as zeros
  return out;
}

function vorbisComment(comments: readonly string[]): Uint8Array {
  const vendor = new TextEncoder().encode('PowerMusic-test');
  const parts: Uint8Array[] = [u32le(vendor.length), vendor, u32le(comments.length)];
  for (const comment of comments) {
    const bytes = new TextEncoder().encode(comment);
    parts.push(u32le(bytes.length), bytes);
  }
  return concatBytes(parts);
}

function picture(type: number, mime: string, data: readonly number[]): Uint8Array {
  const mimeBytes = new TextEncoder().encode(mime);
  return concatBytes([
    u32be(type),
    u32be(mimeBytes.length),
    mimeBytes,
    u32be(0), // description length
    new Uint8Array(16), // width, height, colour depth, palette size
    u32be(data.length),
    Uint8Array.from(data),
  ]);
}

export interface FlacOptions {
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  totalSamples: number;
  comments?: readonly string[];
  picture?: { type: number; mime: string; data: readonly number[] };
}

export function buildFlac(options: FlacOptions): Uint8Array {
  const blocks: { type: number; body: Uint8Array }[] = [
    {
      type: 0,
      body: streamInfo(options.sampleRate, options.channels, options.bitsPerSample, options.totalSamples),
    },
  ];
  if (options.comments) blocks.push({ type: 4, body: vorbisComment(options.comments) });
  if (options.picture) {
    blocks.push({
      type: 6,
      body: picture(options.picture.type, options.picture.mime, options.picture.data),
    });
  }
  const parts: Uint8Array[] = [new TextEncoder().encode('fLaC')];
  blocks.forEach((block, index) => {
    parts.push(blockHeader(block.type, index === blocks.length - 1, block.body.length), block.body);
  });
  return concatBytes(parts);
}
