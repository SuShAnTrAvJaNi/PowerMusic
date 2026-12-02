// Rasterises the PowerMusic app icon into PNG files without external dependencies.
// Run with `npm run icons`. Output: public/icons/icon-192.png, icon-512.png, icon-maskable-512.png.
import { deflateSync } from 'node:zlib';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const OUT_DIR = path.resolve('public/icons');
const BACKGROUND = [11, 13, 20];
const GRADIENT_START = [91, 140, 255];
const GRADIENT_END = [255, 111, 168];
const CORNER_RADIUS = 112;
const SUPERSAMPLE = 2;
// [x, y, width, height] in the 512-unit design grid, matching public/icons/icon.svg.
const BARS = [
  [96, 220, 40, 72],
  [156, 172, 40, 168],
  [216, 128, 40, 256],
  [276, 172, 40, 168],
  [336, 220, 40, 72],
];

function insideRoundedSquare(u, v) {
  const flat = 256 - CORNER_RADIUS;
  const dx = Math.max(Math.abs(u - 256) - flat, 0);
  const dy = Math.max(Math.abs(v - 256) - flat, 0);
  return dx * dx + dy * dy <= CORNER_RADIUS * CORNER_RADIUS;
}

function insideBar(u, v, [x, y, w, h]) {
  const radius = w / 2;
  if (u < x || u > x + w || v < y || v > y + h) return false;
  if (v >= y + radius && v <= y + h - radius) return true;
  const cx = x + radius;
  const cy = v < y + radius ? y + radius : y + h - radius;
  const dx = u - cx;
  const dy = v - cy;
  return dx * dx + dy * dy <= radius * radius;
}

function colourAt(u, v) {
  if (BARS.some((bar) => insideBar(u, v, bar))) {
    const t = Math.min(Math.max((u + v) / 1024, 0), 1);
    return GRADIENT_START.map((start, i) => start + (GRADIENT_END[i] - start) * t);
  }
  return BACKGROUND;
}

function render(size, maskable) {
  const data = Buffer.alloc(size * size * 4);
  const scale = maskable ? 0.8 : 1;
  const samples = SUPERSAMPLE * SUPERSAMPLE;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let inside = 0;
      let r = 0;
      let g = 0;
      let b = 0;
      for (let sy = 0; sy < SUPERSAMPLE; sy++) {
        for (let sx = 0; sx < SUPERSAMPLE; sx++) {
          const px = x + (sx + 0.5) / SUPERSAMPLE;
          const py = y + (sy + 0.5) / SUPERSAMPLE;
          const u = 256 + (((px / size) * 512) - 256) / scale;
          const v = 256 + (((py / size) * 512) - 256) / scale;
          if (!maskable && !insideRoundedSquare(u, v)) continue;
          const [cr, cg, cb] = colourAt(u, v);
          r += cr;
          g += cg;
          b += cb;
          inside++;
        }
      }
      if (inside === 0) continue;
      const idx = (y * size + x) * 4;
      data[idx] = Math.round(r / inside);
      data[idx + 1] = Math.round(g / inside);
      data[idx + 2] = Math.round(b / inside);
      data[idx + 3] = Math.round((255 * inside) / samples);
    }
  }
  return data;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const typeBuffer = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])));
  return Buffer.concat([length, typeBuffer, data, crc]);
}

function encodePng(size, rgba) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0; // filter: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  return Buffer.concat([
    signature,
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

const TARGETS = [
  { file: 'icon-192.png', size: 192, maskable: false },
  { file: 'icon-512.png', size: 512, maskable: false },
  { file: 'icon-maskable-512.png', size: 512, maskable: true },
];

await mkdir(OUT_DIR, { recursive: true });
for (const target of TARGETS) {
  const png = encodePng(target.size, render(target.size, target.maskable));
  await writeFile(path.join(OUT_DIR, target.file), png);
  console.log(`wrote public/icons/${target.file} (${png.length} bytes)`);
}
