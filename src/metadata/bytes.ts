// Byte-level helpers shared by the ID3, FLAC and MP3 parsers. All reads are bounds-safe:
// out-of-range offsets return 0 instead of throwing, so truncated files degrade gracefully.

export function u8(bytes: Uint8Array, offset: number): number {
  return bytes[offset] ?? 0;
}

export function ascii(bytes: Uint8Array, offset: number, length: number): string {
  let out = '';
  for (let i = 0; i < length; i++) out += String.fromCharCode(u8(bytes, offset + i));
  return out;
}

export function u32be(bytes: Uint8Array, offset: number): number {
  return (
    u8(bytes, offset) * 0x1000000 +
    (u8(bytes, offset + 1) << 16) +
    (u8(bytes, offset + 2) << 8) +
    u8(bytes, offset + 3)
  );
}

export function u32le(bytes: Uint8Array, offset: number): number {
  return (
    u8(bytes, offset) +
    (u8(bytes, offset + 1) << 8) +
    (u8(bytes, offset + 2) << 16) +
    u8(bytes, offset + 3) * 0x1000000
  );
}

// ID3 "synchsafe" integers carry 7 bits per byte.
export function synchsafe(bytes: Uint8Array, offset: number): number {
  return (
    (u8(bytes, offset) & 0x7f) * 0x200000 +
    (u8(bytes, offset + 1) & 0x7f) * 0x4000 +
    (u8(bytes, offset + 2) & 0x7f) * 0x80 +
    (u8(bytes, offset + 3) & 0x7f)
  );
}

export function decodeLatin1(bytes: Uint8Array): string {
  return new TextDecoder('windows-1252').decode(bytes);
}

export function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder('utf-8').decode(bytes);
}

// Reverses ID3 unsynchronisation: every 0xFF 0x00 pair becomes 0xFF.
export function removeUnsynchronisation(bytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(bytes.length);
  let written = 0;
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i] ?? 0;
    out[written++] = byte;
    if (byte === 0xff && bytes[i + 1] === 0x00) i++;
  }
  return out.slice(0, written);
}

export function sniffImageMime(bytes: Uint8Array): string | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return 'image/png';
  }
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') {
    return 'image/webp';
  }
  return null;
}
