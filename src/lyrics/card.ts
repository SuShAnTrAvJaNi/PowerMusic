// Lyric Card export: 1080 x 1350 PNG made from 1 to 5 consecutive lines.
import { oklchToRgb, rgbToCss, type Oklch } from '../visual/oklch';
import { DEFAULT_PALETTE } from '../visual/palette';
import { MAX_CARD_LINES } from './model';

export const CARD_WIDTH = 1080;
export const CARD_HEIGHT = 1350;
const PADDING = 96;
const MAX_TEXT_HEIGHT = CARD_HEIGHT - PADDING * 2 - 160;
const FONT_FAMILY = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const MAX_FONT_PX = 76;
const MIN_FONT_PX = 40;
const LINE_HEIGHT = 1.32;

export type TextMeasure = (text: string) => number;

// Splits a single word that is wider than the line into pieces that fit.
function splitWord(word: string, maxWidth: number, measure: TextMeasure): string[] {
  const pieces: string[] = [];
  let rest = word;
  while (measure(rest) > maxWidth && rest.length > 1) {
    let cut = rest.length - 1;
    while (cut > 1 && measure(rest.slice(0, cut)) > maxWidth) cut -= 1;
    pieces.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  pieces.push(rest);
  return pieces;
}

// Greedy word wrap. Overlong words are split by character.
export function wrapText(text: string, maxWidth: number, measure: TextMeasure): string[] {
  const words = text.split(/\s+/).filter((word) => word !== '');
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    for (const piece of splitWord(word, maxWidth, measure)) {
      if (current === '') {
        current = piece;
      } else if (measure(`${current} ${piece}`) <= maxWidth) {
        current = `${current} ${piece}`;
      } else {
        lines.push(current);
        current = piece;
      }
    }
  }
  if (current !== '') lines.push(current);
  return lines;
}

// Chooses the largest font size at which every line fits the card.
export function layoutCard(
  lines: readonly string[],
  maxWidth: number,
  measureAt: (text: string, fontPx: number) => number,
): { fontPx: number; wrapped: string[] } {
  for (let fontPx = MAX_FONT_PX; fontPx >= MIN_FONT_PX; fontPx -= 4) {
    const wrapped = lines.flatMap((line) => wrapText(line, maxWidth, (text) => measureAt(text, fontPx)));
    const height = wrapped.length * fontPx * LINE_HEIGHT;
    if (height <= MAX_TEXT_HEIGHT) return { fontPx, wrapped };
  }
  const wrapped = lines.flatMap((line) => wrapText(line, maxWidth, (text) => measureAt(text, MIN_FONT_PX)));
  return { fontPx: MIN_FONT_PX, wrapped };
}

export interface LyricCardInput {
  lines: readonly string[];
  title: string;
  artist: string;
  palette?: readonly Oklch[];
}

export async function renderLyricCard(input: LyricCardInput): Promise<Blob> {
  if (input.lines.length < 1 || input.lines.length > MAX_CARD_LINES) {
    throw new Error(`A lyric card needs 1 to ${MAX_CARD_LINES} lines, got ${input.lines.length}`);
  }
  if (typeof OffscreenCanvas === 'undefined') {
    throw new Error('Lyric cards need OffscreenCanvas, which this browser does not support');
  }

  const canvas = new OffscreenCanvas(CARD_WIDTH, CARD_HEIGHT);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not create a 2D context for the lyric card');

  const palette = input.palette && input.palette.length > 0 ? input.palette : DEFAULT_PALETTE;
  const top = rgbToCss(oklchToRgb(palette[0] ?? DEFAULT_PALETTE[0]!));
  const bottom = rgbToCss(oklchToRgb(palette[palette.length - 1] ?? DEFAULT_PALETTE[1]!));
  const gradient = ctx.createLinearGradient(0, 0, 0, CARD_HEIGHT);
  gradient.addColorStop(0, top);
  gradient.addColorStop(1, bottom);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);
  ctx.fillStyle = 'rgba(8, 10, 16, 0.42)';
  ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);

  const maxWidth = CARD_WIDTH - PADDING * 2;
  const { fontPx, wrapped } = layoutCard(input.lines, maxWidth, (text, px) => {
    ctx.font = `600 ${px}px ${FONT_FAMILY}`;
    return ctx.measureText(text).width;
  });

  ctx.font = `600 ${fontPx}px ${FONT_FAMILY}`;
  ctx.fillStyle = '#ffffff';
  ctx.textBaseline = 'middle';
  const blockHeight = wrapped.length * fontPx * LINE_HEIGHT;
  let y = (CARD_HEIGHT - blockHeight) / 2 + (fontPx * LINE_HEIGHT) / 2 - 40;
  for (const line of wrapped) {
    ctx.fillText(line, PADDING, y);
    y += fontPx * LINE_HEIGHT;
  }

  ctx.font = `500 34px ${FONT_FAMILY}`;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.78)';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(input.title, PADDING, CARD_HEIGHT - PADDING - 48);
  ctx.font = `400 30px ${FONT_FAMILY}`;
  ctx.fillText(input.artist, PADDING, CARD_HEIGHT - PADDING);

  return canvas.convertToBlob({ type: 'image/png' });
}
