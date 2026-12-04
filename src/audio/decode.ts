// Decodes a track blob into an AudioBuffer and copies channel data for transfer to workers.

export async function decodeTrack(context: BaseAudioContext, blob: Blob): Promise<AudioBuffer> {
  const data = await blob.arrayBuffer();
  return context.decodeAudioData(data);
}

// Copies every channel so the buffer's own storage is never detached or transferred.
export function copyChannels(buffer: AudioBuffer): Float32Array[] {
  const channels: Float32Array[] = [];
  for (let index = 0; index < buffer.numberOfChannels; index++) {
    channels.push(Float32Array.from(buffer.getChannelData(index)));
  }
  return channels;
}

export function audioBufferFromChannels(channels: readonly Float32Array[], sampleRate: number): AudioBuffer {
  const length = channels[0]?.length ?? 0;
  const buffer = new AudioBuffer({ length, numberOfChannels: Math.max(1, channels.length), sampleRate });
  channels.forEach((channel, index) => buffer.copyToChannel(channel as Float32Array<ArrayBuffer>, index));
  return buffer;
}

// Source format read from a container header, before Web Audio resamples to the context rate.
export interface SourceHeader {
  format: 'flac' | 'wav';
  sampleRate: number;
  channels: number;
  bitDepth: number;
}

// Enough for a FLAC STREAMINFO block or a WAV fmt chunk that follows a few metadata chunks.
export const SOURCE_HEADER_BYTES = 64 * 1024;

const FLAC_MAGIC = [0x66, 0x4c, 0x61, 0x43]; // "fLaC"
const STREAMINFO_OFFSET = 8; // magic (4) + metadata block header (4)
const STREAMINFO_MIN_LENGTH = 34;

function ascii(bytes: Uint8Array, offset: number, length: number): string {
  let text = '';
  for (let i = 0; i < length; i++) text += String.fromCharCode(bytes[offset + i] ?? 0);
  return text;
}

// Returns null for anything that is not FLAC or WAV, or whose header is truncated or zeroed.
// Other formats (MP3, AAC, ALAC) have no fixed header we can read here, so they are not guessed.
export function parseSourceHeader(bytes: Uint8Array): SourceHeader | null {
  if (bytes.length >= 8 && FLAC_MAGIC.every((byte, i) => bytes[i] === byte)) {
    const start = STREAMINFO_OFFSET;
    if (bytes.length < start + STREAMINFO_MIN_LENGTH) return null;
    // STREAMINFO: min/max block size (4), min/max frame size (6), then sample rate, channels, bits.
    const packed = ((bytes[start + 10] ?? 0) << 16) | ((bytes[start + 11] ?? 0) << 8) | (bytes[start + 12] ?? 0);
    const sampleRate = packed >>> 4;
    const channels = ((packed >>> 1) & 0x07) + 1;
    const bitDepth = (((packed & 0x01) << 4) | ((bytes[start + 13] ?? 0) >>> 4)) + 1;
    if (sampleRate <= 0 || bitDepth <= 0) return null;
    return { format: 'flac', sampleRate, channels, bitDepth };
  }

  if (bytes.length >= 12 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WAVE') {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let offset = 12;
    // Walk chunks instead of assuming fmt sits at a fixed offset; LIST and other chunks may precede it.
    while (offset + 8 <= bytes.length) {
      const id = ascii(bytes, offset, 4);
      const size = view.getUint32(offset + 4, true);
      if (id === 'fmt ') {
        if (offset + 8 + 16 > bytes.length) return null;
        const body = offset + 8;
        const channels = view.getUint16(body + 2, true);
        const sampleRate = view.getUint32(body + 4, true);
        const bitDepth = view.getUint16(body + 14, true);
        if (channels <= 0 || sampleRate <= 0 || bitDepth <= 0) return null;
        return { format: 'wav', sampleRate, channels, bitDepth };
      }
      // Chunks are word-aligned: odd sizes carry one padding byte.
      offset += 8 + size + (size & 1);
    }
    return null;
  }

  return null;
}

// Reads only the first bytes of a file, so probing a track never loads the whole blob.
export async function readSourceHeader(blob: Blob): Promise<SourceHeader | null> {
  const head = new Uint8Array(await blob.slice(0, SOURCE_HEADER_BYTES).arrayBuffer());
  return parseSourceHeader(head);
}
