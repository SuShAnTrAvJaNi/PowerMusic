import type { ArtworkData, ParsedTags, ReplayGainInfo } from './types';
import {
  ascii,
  decodeLatin1,
  decodeUtf8,
  removeUnsynchronisation,
  sniffImageMime,
  synchsafe,
  u32be,
  u8,
} from './bytes';

export const MAX_ARTWORK_BYTES = 8 * 1024 * 1024;
const MAX_TAG_BYTES = 16 * 1024 * 1024;
const FRAME_ID = /^[A-Z0-9]{4}$/;

export interface Id3v2Result {
  version: 3 | 4;
  tags: ParsedTags;
  replayGain: ReplayGainInfo;
  artwork: ArtworkData | null;
  durationMsHint: number | null;
}

interface Accumulator {
  tags: ParsedTags;
  replayGain: ReplayGainInfo;
  artwork: ArtworkData | null;
  artworkType: number;
  durationMsHint: number | null;
}

export function isId3Header(header: Uint8Array): boolean {
  return ascii(header, 0, 3) === 'ID3';
}

// Returns the full tag length (header, body and optional v2.4 footer), or null for
// anything that is not a valid ID3v2.3 or ID3v2.4 header. ID3v2.2 is not supported.
export function id3v2TotalSize(header: Uint8Array): number | null {
  if (header.length < 10 || !isId3Header(header)) return null;
  const major = u8(header, 3);
  if (major !== 3 && major !== 4) return null;
  for (let i = 6; i < 10; i++) {
    if ((u8(header, i) & 0x80) !== 0) return null;
  }
  const size = synchsafe(header, 6);
  const footer = major === 4 && (u8(header, 5) & 0x10) !== 0 ? 10 : 0;
  return 10 + size + footer;
}

export function parseNumber(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function parseId3v2(tag: Uint8Array): Id3v2Result {
  const total = id3v2TotalSize(tag);
  if (total === null || tag.length < total) throw new Error('Incomplete or invalid ID3v2 tag');
  if (total > MAX_TAG_BYTES) throw new Error('ID3v2 tag exceeds the 16 MB limit');

  const version: 3 | 4 = u8(tag, 3) === 4 ? 4 : 3;
  const flags = u8(tag, 5);
  const footer = version === 4 && (flags & 0x10) !== 0 ? 10 : 0;

  let body = tag.subarray(10, total - footer);
  // ID3v2.3 applies unsynchronisation to the whole tag body. ID3v2.4 applies it per frame.
  if (version === 3 && (flags & 0x80) !== 0) body = removeUnsynchronisation(body);

  let start = 0;
  if ((flags & 0x40) !== 0 && body.length >= 4) {
    // v2.4 extended header size includes its own four bytes; v2.3 excludes them.
    start = version === 4 ? synchsafe(body, 0) : u32be(body, 0) + 4;
  }

  const acc: Accumulator = {
    tags: {},
    replayGain: {},
    artwork: null,
    artworkType: -1,
    durationMsHint: null,
  };
  parseFrames(body, start, version, acc);

  return {
    version,
    tags: acc.tags,
    replayGain: acc.replayGain,
    artwork: acc.artwork,
    durationMsHint: acc.durationMsHint,
  };
}

function parseFrames(body: Uint8Array, start: number, version: 3 | 4, acc: Accumulator): void {
  let pos = start;
  while (pos + 10 <= body.length) {
    if (u8(body, pos) === 0) break; // padding
    const id = ascii(body, pos, 4);
    if (!FRAME_ID.test(id)) break;
    const size = version === 4 ? synchsafe(body, pos + 4) : u32be(body, pos + 4);
    const formatFlags = u8(body, pos + 9);
    pos += 10;
    if (pos + size > body.length) break;
    const raw = body.subarray(pos, pos + size);
    pos += size;
    const data = unpackFrame(raw, version, formatFlags);
    if (data && data.length > 0) handleFrame(id, data, acc);
  }
}

function unpackFrame(data: Uint8Array, version: 3 | 4, formatFlags: number): Uint8Array | null {
  let out = data;
  if (version === 4) {
    if ((formatFlags & 0x0c) !== 0) return null; // compression or encryption: unsupported
    if ((formatFlags & 0x02) !== 0) out = removeUnsynchronisation(out);
    if ((formatFlags & 0x01) !== 0) out = out.subarray(4); // data length indicator
    if ((formatFlags & 0x40) !== 0) out = out.subarray(1); // grouping identity
  } else {
    if ((formatFlags & 0xc0) !== 0) return null; // compression or encryption: unsupported
    if ((formatFlags & 0x20) !== 0) out = out.subarray(1); // grouping identity
  }
  return out;
}

function handleFrame(id: string, data: Uint8Array, acc: Accumulator): void {
  if (id === 'TXXX') {
    applyUserText(data, acc);
  } else if (id === 'APIC') {
    applyPicture(data, acc);
  } else if (id.startsWith('T')) {
    const text = decodeTextFrame(data);
    if (text) applyText(id, text, acc);
  }
}

function applyText(id: string, text: string, acc: Accumulator): void {
  switch (id) {
    case 'TIT2':
      acc.tags.title = text;
      break;
    case 'TPE1':
      acc.tags.artist = text;
      break;
    case 'TPE2':
      acc.tags.albumArtist = text;
      break;
    case 'TALB':
      acc.tags.album = text;
      break;
    case 'TRCK': {
      const track = leadingInt(text);
      if (track !== null) acc.tags.trackNumber = track;
      break;
    }
    case 'TPOS': {
      const disc = leadingInt(text);
      if (disc !== null) acc.tags.discNumber = disc;
      break;
    }
    case 'TDRC':
    case 'TYER':
      acc.tags.year = text.slice(0, 4);
      break;
    case 'TCON':
      acc.tags.genre = text;
      break;
    case 'TLEN': {
      const ms = Number.parseInt(text, 10);
      if (Number.isFinite(ms) && ms > 0) acc.durationMsHint = ms;
      break;
    }
    default:
      break;
  }
}

function applyUserText(data: Uint8Array, acc: Accumulator): void {
  const encoding = u8(data, 0);
  const [descriptionBytes, valueBytes] = splitTerminated(data.subarray(1), encoding);
  const description = decodeEncodedText(descriptionBytes, encoding).replace(/\u0000/g, '').trim().toUpperCase();
  const value = cleanText(decodeEncodedText(valueBytes, encoding));
  if (!value) return;

  const number = parseNumber(value);
  switch (description) {
    case 'REPLAYGAIN_TRACK_GAIN':
      if (number !== undefined) acc.replayGain.trackGainDb = number;
      break;
    case 'REPLAYGAIN_TRACK_PEAK':
      if (number !== undefined) acc.replayGain.trackPeak = number;
      break;
    case 'REPLAYGAIN_ALBUM_GAIN':
      if (number !== undefined) acc.replayGain.albumGainDb = number;
      break;
    case 'REPLAYGAIN_ALBUM_PEAK':
      if (number !== undefined) acc.replayGain.albumPeak = number;
      break;
    default:
      break;
  }
}

function applyPicture(data: Uint8Array, acc: Accumulator): void {
  const encoding = u8(data, 0);
  const mimeEnd = data.indexOf(0, 1);
  if (mimeEnd < 0) return;
  const declaredMime = decodeLatin1(data.subarray(1, mimeEnd));
  if (declaredMime === '-->') return; // picture is an external URL, not embedded bytes
  const pictureType = u8(data, mimeEnd + 1);
  const [, pictureBytes] = splitTerminated(data.subarray(mimeEnd + 2), encoding);
  if (pictureBytes.length === 0 || pictureBytes.length > MAX_ARTWORK_BYTES) return;

  // Prefer the front cover (type 3) over other embedded pictures.
  if (acc.artwork && !(pictureType === 3 && acc.artworkType !== 3)) return;

  const mime =
    sniffImageMime(pictureBytes) ?? (declaredMime.startsWith('image/') ? declaredMime : 'image/jpeg');
  acc.artwork = { mime, bytes: pictureBytes.slice().buffer as ArrayBuffer };
  acc.artworkType = pictureType;
}

function decodeTextFrame(data: Uint8Array): string {
  return cleanText(decodeEncodedText(data.subarray(1), u8(data, 0)));
}

// Multi-valued text frames separate their values with NUL characters.
function cleanText(text: string): string {
  return text
    .split('\u0000')
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .join(' / ');
}

function decodeEncodedText(bytes: Uint8Array, encoding: number): string {
  switch (encoding) {
    case 1:
      return decodeUtf16WithBom(bytes);
    case 2:
      return new TextDecoder('utf-16be').decode(bytes);
    case 3:
      return decodeUtf8(bytes);
    case 0:
    default:
      return decodeLatin1(bytes);
  }
}

function decodeUtf16WithBom(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  }
  return new TextDecoder('utf-16le').decode(bytes);
}

// Splits "terminated" fields. UTF-16 terminators are two NUL bytes on an even boundary.
function splitTerminated(bytes: Uint8Array, encoding: number): [Uint8Array, Uint8Array] {
  const wide = encoding === 1 || encoding === 2;
  if (!wide) {
    const at = bytes.indexOf(0);
    return at < 0 ? [bytes, new Uint8Array(0)] : [bytes.subarray(0, at), bytes.subarray(at + 1)];
  }
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    if (bytes[i] === 0 && bytes[i + 1] === 0) {
      return [bytes.subarray(0, i), bytes.subarray(i + 2)];
    }
  }
  return [bytes, new Uint8Array(0)];
}

function leadingInt(value: string): number | null {
  const parsed = Number.parseInt(value.split('/')[0] ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

// ID3v1 is a fixed 128-byte tag at the end of the file. Used as a fallback under ID3v2.
export function parseId3v1(tag: Uint8Array): ParsedTags | null {
  if (tag.length !== 128 || ascii(tag, 0, 3) !== 'TAG') return null;

  const field = (start: number, length: number): string => {
    const slice = tag.subarray(start, start + length);
    const end = slice.indexOf(0);
    return decodeLatin1(end < 0 ? slice : slice.subarray(0, end)).trim();
  };

  const tags: ParsedTags = {};
  const title = field(3, 30);
  const artist = field(33, 30);
  const album = field(63, 30);
  const year = field(93, 4);
  if (title) tags.title = title;
  if (artist) tags.artist = artist;
  if (album) tags.album = album;
  if (year) tags.year = year;
  // ID3v1.1 stores the track number in the last byte of the comment field.
  if (u8(tag, 125) === 0 && u8(tag, 126) !== 0) tags.trackNumber = u8(tag, 126);
  return tags;
}
