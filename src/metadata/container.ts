import { ascii, decodeUtf8, sniffImageMime, u32be, u32le, u8 } from './bytes';
import {
  MAX_ARTWORK_BYTES,
  id3v2TotalSize,
  isId3Header,
  parseId3v1,
  parseId3v2,
  parseNumber,
  type Id3v2Result,
} from './id3';
import type {
  ArtworkData,
  AudioFormat,
  ByteSource,
  DurationSource,
  ParsedMetadata,
  ParsedTags,
  ReplayGainInfo,
} from './types';

const MPEG1_LAYER3_BITRATES = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
const MPEG2_LAYER3_BITRATES = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];
// Keyed by the 2-bit MPEG version field: 3 = MPEG-1, 2 = MPEG-2, 0 = MPEG-2.5.
const SAMPLE_RATES: Record<number, readonly number[]> = {
  3: [44100, 48000, 32000],
  2: [22050, 24000, 16000],
  0: [11025, 12000, 8000],
};
const SCAN_BYTES = 64 * 1024;

export interface Mp3FrameHeader {
  sampleRate: number;
  channels: number;
  bitrateKbps: number;
  samplesPerFrame: number;
  frameLength: number;
  sideInfoBytes: number;
  crcBytes: number;
}

interface FrameLocation {
  offset: number;
  header: Mp3FrameHeader;
}

interface StreamInfo {
  sampleRate: number;
  channels: number;
  bitDepth: number;
  totalSamples: number;
}

interface PictureBlock {
  type: number;
  mime: string;
  data: Uint8Array;
}

export function detectFormat(head: Uint8Array): AudioFormat {
  if (ascii(head, 0, 4) === 'fLaC') return 'flac';
  if (ascii(head, 0, 3) === 'ID3') return 'mp3';
  // MPEG audio frame sync: 11 set bits, then Layer III (layer bits 01).
  if (u8(head, 0) === 0xff && (u8(head, 1) & 0xe6) === 0xe2) return 'mp3';
  if (ascii(head, 0, 4) === 'OggS') return 'ogg';
  if (ascii(head, 0, 4) === 'RIFF' && ascii(head, 8, 4) === 'WAVE') return 'wav';
  if (ascii(head, 4, 4) === 'ftyp') return 'mp4';
  return 'unknown';
}

export function parseMp3FrameHeader(bytes: Uint8Array, offset = 0): Mp3FrameHeader | null {
  if (u8(bytes, offset) !== 0xff) return null;
  const b1 = u8(bytes, offset + 1);
  const b2 = u8(bytes, offset + 2);
  const b3 = u8(bytes, offset + 3);
  if ((b1 & 0xe0) !== 0xe0) return null;

  const versionBits = (b1 >> 3) & 0x03;
  if (versionBits === 1) return null; // reserved
  if (((b1 >> 1) & 0x03) !== 1) return null; // only Layer III is supported

  const bitrateIndex = (b2 >> 4) & 0x0f;
  if (bitrateIndex === 0 || bitrateIndex === 15) return null;
  const sampleRateIndex = (b2 >> 2) & 0x03;
  if (sampleRateIndex === 3) return null;
  const padding = (b2 >> 1) & 0x01;
  const mono = ((b3 >> 6) & 0x03) === 3;

  const mpeg1 = versionBits === 3;
  const bitrateKbps = (mpeg1 ? MPEG1_LAYER3_BITRATES : MPEG2_LAYER3_BITRATES)[bitrateIndex] ?? 0;
  const sampleRate = SAMPLE_RATES[versionBits]?.[sampleRateIndex];
  if (sampleRate === undefined || bitrateKbps === 0) return null;

  const samplesPerFrame = mpeg1 ? 1152 : 576;
  const frameLength = Math.floor(((samplesPerFrame / 8) * bitrateKbps * 1000) / sampleRate) + padding;
  const sideInfoBytes = mpeg1 ? (mono ? 17 : 32) : mono ? 9 : 17;
  const crcBytes = (b1 & 0x01) === 0 ? 2 : 0;

  return {
    sampleRate,
    channels: mono ? 1 : 2,
    bitrateKbps,
    samplesPerFrame,
    frameLength,
    sideInfoBytes,
    crcBytes,
  };
}

export async function parseAudioFile(source: ByteSource): Promise<ParsedMetadata> {
  const head = await source.read(0, Math.min(12, source.size));
  const format = detectFormat(head);
  switch (format) {
    case 'flac':
      return parseFlac(source);
    case 'mp3':
      return parseMp3(source);
    default:
      return untaggedMetadata(format);
  }
}

function untaggedMetadata(format: AudioFormat): ParsedMetadata {
  return {
    tags: {},
    audio: {
      format,
      sampleRate: null,
      channels: null,
      bitDepth: null,
      durationSec: null,
      durationSource: null,
    },
    replayGain: {},
    artwork: null,
  };
}

async function parseMp3(source: ByteSource): Promise<ParsedMetadata> {
  const probe = await source.read(0, Math.min(10, source.size));
  let id3: Id3v2Result | null = null;
  let audioStart = 0;
  const tagSize = isId3Header(probe) ? id3v2TotalSize(probe) : null;
  if (tagSize !== null && tagSize <= source.size) {
    id3 = parseId3v2(await source.read(0, tagSize));
    audioStart = tagSize;
  }

  let id3v1: ParsedTags | null = null;
  let id3v1Size = 0;
  if (source.size - audioStart >= 128) {
    id3v1 = parseId3v1(await source.read(source.size - 128, 128));
    if (id3v1 !== null) id3v1Size = 128;
  }

  const frame = await findFirstFrame(source, audioStart);
  let durationSec: number | null = null;
  let durationSource: DurationSource | null = null;

  if (frame) {
    const frameCount = await readXingFrameCount(source, frame);
    if (frameCount !== null) {
      durationSec = (frameCount * frame.header.samplesPerFrame) / frame.header.sampleRate;
      durationSource = 'xing';
    } else {
      const audioBytes = source.size - audioStart - id3v1Size;
      if (audioBytes > 0) {
        durationSec = (audioBytes * 8) / (frame.header.bitrateKbps * 1000);
        durationSource = 'bitrate-estimate';
      }
    }
  }

  if (durationSec === null && id3 !== null && id3.durationMsHint !== null) {
    durationSec = id3.durationMsHint / 1000;
    durationSource = 'tag';
  }

  return {
    tags: mergeTags(id3v1 ?? {}, id3?.tags ?? {}),
    audio: {
      format: 'mp3',
      sampleRate: frame?.header.sampleRate ?? null,
      channels: frame?.header.channels ?? null,
      bitDepth: null,
      durationSec,
      durationSource,
    },
    replayGain: id3?.replayGain ?? {},
    artwork: id3?.artwork ?? null,
  };
}

// ID3v2 values take precedence over ID3v1 values for the same field.
function mergeTags(base: ParsedTags, override: ParsedTags): ParsedTags {
  const merged: ParsedTags = { ...base };
  for (const key of Object.keys(override) as (keyof ParsedTags)[]) {
    const value = override[key];
    if (value !== undefined) Object.assign(merged, { [key]: value });
  }
  return merged;
}

async function findFirstFrame(source: ByteSource, start: number): Promise<FrameLocation | null> {
  if (start >= source.size) return null;
  const chunk = await source.read(start, Math.min(SCAN_BYTES, source.size - start));
  for (let i = 0; i + 4 <= chunk.length; i++) {
    if (chunk[i] !== 0xff) continue;
    const header = parseMp3FrameHeader(chunk, i);
    if (!header) continue;
    // Confirm with the next frame's sync word when it is inside the scanned window.
    const next = i + header.frameLength;
    if (next + 2 <= chunk.length && !(chunk[next] === 0xff && ((chunk[next + 1] ?? 0) & 0xe0) === 0xe0)) {
      continue;
    }
    return { offset: start + i, header };
  }
  return null;
}

// Reads the frame count from a Xing or Info header, which gives an exact VBR duration.
async function readXingFrameCount(source: ByteSource, frame: FrameLocation): Promise<number | null> {
  const xingOffset = 4 + frame.header.crcBytes + frame.header.sideInfoBytes;
  const window = await source.read(frame.offset, xingOffset + 16);
  const tag = ascii(window, xingOffset, 4);
  if (tag !== 'Xing' && tag !== 'Info') return null;
  const flags = u32be(window, xingOffset + 4);
  if ((flags & 0x01) === 0) return null;
  const frames = u32be(window, xingOffset + 8);
  return frames > 0 ? frames : null;
}

async function parseFlac(source: ByteSource): Promise<ParsedMetadata> {
  let info: StreamInfo | null = null;
  let comments = new Map<string, string>();
  let picture: PictureBlock | null = null;
  let pos = 4; // skip the "fLaC" marker
  let isLast = false;

  while (!isLast && pos + 4 <= source.size) {
    const header = await source.read(pos, 4);
    const first = u8(header, 0);
    isLast = (first & 0x80) !== 0;
    const type = first & 0x7f;
    const length = (u8(header, 1) << 16) | (u8(header, 2) << 8) | u8(header, 3);
    pos += 4;
    if (pos + length > source.size) break;

    const wanted = type === 0 || type === 4 || (type === 6 && length <= MAX_ARTWORK_BYTES + 1024);
    if (wanted) {
      const body = await source.read(pos, length);
      if (type === 0) {
        info = parseStreamInfo(body);
      } else if (type === 4) {
        comments = parseVorbisComments(body);
      } else {
        const candidate = parsePicture(body);
        if (candidate && (picture === null || (candidate.type === 3 && picture.type !== 3))) {
          picture = candidate;
        }
      }
    }
    pos += length;
  }

  return {
    tags: tagsFromComments(comments),
    audio: {
      format: 'flac',
      sampleRate: info?.sampleRate ?? null,
      channels: info?.channels ?? null,
      bitDepth: info?.bitDepth ?? null,
      durationSec: info && info.totalSamples > 0 ? info.totalSamples / info.sampleRate : null,
      durationSource: info && info.totalSamples > 0 ? 'streaminfo' : null,
    },
    replayGain: replayGainFromComments(comments),
    artwork: artworkFrom(picture),
  };
}

function parseStreamInfo(body: Uint8Array): StreamInfo | null {
  if (body.length < 18) return null;
  // Bit layout (after the 10 bytes of block/frame sizes): 20-bit sample rate,
  // 3-bit channels-1, 5-bit bits-per-sample-1, 36-bit total samples.
  const sampleRate = (u8(body, 10) << 12) | (u8(body, 11) << 4) | (u8(body, 12) >> 4);
  const channels = ((u8(body, 12) >> 1) & 0x07) + 1;
  const bitDepth = (((u8(body, 12) & 0x01) << 4) | (u8(body, 13) >> 4)) + 1;
  const totalSamples = (u8(body, 13) & 0x0f) * 0x100000000 + u32be(body, 14);
  return { sampleRate, channels, bitDepth, totalSamples };
}

function parseVorbisComments(body: Uint8Array): Map<string, string> {
  const map = new Map<string, string>();
  const vendorLength = u32le(body, 0);
  let pos = 4 + vendorLength;
  if (pos + 4 > body.length) return map;
  const count = u32le(body, pos);
  pos += 4;
  for (let i = 0; i < count && pos + 4 <= body.length; i++) {
    const length = u32le(body, pos);
    pos += 4;
    if (pos + length > body.length) break;
    const entry = decodeUtf8(body.subarray(pos, pos + length));
    pos += length;
    const eq = entry.indexOf('=');
    if (eq <= 0) continue;
    const key = entry.slice(0, eq).toUpperCase();
    if (!map.has(key)) map.set(key, entry.slice(eq + 1).trim());
  }
  return map;
}

function parsePicture(body: Uint8Array): PictureBlock | null {
  const type = u32be(body, 0);
  const mimeLength = u32be(body, 4);
  let pos = 8 + mimeLength;
  if (pos + 4 > body.length) return null;
  const mime = decodeUtf8(body.subarray(8, 8 + mimeLength));
  const descriptionLength = u32be(body, pos);
  // Skip the description, then width, height, colour depth and palette size (16 bytes).
  pos += 4 + descriptionLength + 16;
  if (pos + 4 > body.length) return null;
  const dataLength = u32be(body, pos);
  const start = pos + 4;
  if (dataLength > MAX_ARTWORK_BYTES || start + dataLength > body.length) return null;
  return { type, mime, data: body.subarray(start, start + dataLength) };
}

function tagsFromComments(comments: Map<string, string>): ParsedTags {
  const tags: ParsedTags = {};
  const title = comments.get('TITLE');
  const artist = comments.get('ARTIST');
  const albumArtist = comments.get('ALBUMARTIST') ?? comments.get('ALBUM ARTIST');
  const album = comments.get('ALBUM');
  const genre = comments.get('GENRE');
  const year = (comments.get('DATE') ?? comments.get('YEAR'))?.slice(0, 4);
  const track = parseNumber(comments.get('TRACKNUMBER'));
  const disc = parseNumber(comments.get('DISCNUMBER'));
  if (title) tags.title = title;
  if (artist) tags.artist = artist;
  if (albumArtist) tags.albumArtist = albumArtist;
  if (album) tags.album = album;
  if (genre) tags.genre = genre;
  if (year) tags.year = year;
  if (track !== undefined && track > 0) tags.trackNumber = Math.trunc(track);
  if (disc !== undefined && disc > 0) tags.discNumber = Math.trunc(disc);
  return tags;
}

function replayGainFromComments(comments: Map<string, string>): ReplayGainInfo {
  const info: ReplayGainInfo = {};
  const trackGain = parseNumber(comments.get('REPLAYGAIN_TRACK_GAIN'));
  const trackPeak = parseNumber(comments.get('REPLAYGAIN_TRACK_PEAK'));
  const albumGain = parseNumber(comments.get('REPLAYGAIN_ALBUM_GAIN'));
  const albumPeak = parseNumber(comments.get('REPLAYGAIN_ALBUM_PEAK'));
  if (trackGain !== undefined) info.trackGainDb = trackGain;
  if (trackPeak !== undefined) info.trackPeak = trackPeak;
  if (albumGain !== undefined) info.albumGainDb = albumGain;
  if (albumPeak !== undefined) info.albumPeak = albumPeak;
  return info;
}

function artworkFrom(picture: PictureBlock | null): ArtworkData | null {
  if (!picture || picture.data.length === 0) return null;
  const mime = sniffImageMime(picture.data) ?? (picture.mime.startsWith('image/') ? picture.mime : 'image/jpeg');
  return { mime, bytes: picture.data.slice().buffer as ArrayBuffer };
}
