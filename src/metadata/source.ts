import type { ByteSource } from './types';

// Wraps a Blob or File so parsers read only the byte ranges they need.
export function fileByteSource(blob: Blob): ByteSource {
  return {
    size: blob.size,
    async read(offset: number, length: number): Promise<Uint8Array> {
      const start = Math.max(0, offset);
      const end = Math.min(blob.size, offset + length);
      if (end <= start) return new Uint8Array(0);
      const buffer = await blob.slice(start, end).arrayBuffer();
      return new Uint8Array(buffer);
    },
  };
}
