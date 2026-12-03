// LRC parser. Supports [mm:ss.xx] stamps (1 to 3 fractional digits, or a colon), several stamps per
// line, the [offset:+/-ms] header, and translations written as a second line with the same stamp.
import { fillLineEnds, type LyricLine, type LyricsDocument } from './model';

const STAMP_SOURCE = String.raw`\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]`;
const ID_TAG = /^\[[a-zA-Z]+:/;
const OFFSET_TAG = /^\[offset:\s*([-+]?\d+)\s*\]$/i;
const SAME_TIME_EPSILON = 1e-3;

interface Entry {
  time: number;
  text: string;
}

function stampToSeconds(minutes: string, seconds: string, fraction: string | undefined): number {
  const fractional = fraction ? Number(fraction) / 10 ** fraction.length : 0;
  return Number(minutes) * 60 + Number(seconds) + fractional;
}

export function parseLrc(source: string): LyricsDocument {
  let offsetMs = 0;
  const entries: Entry[] = [];

  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === '') continue;

    const offsetMatch = OFFSET_TAG.exec(line);
    if (offsetMatch) {
      offsetMs = Number(offsetMatch[1]);
      continue;
    }
    if (ID_TAG.test(line)) continue;

    const stamps = new RegExp(STAMP_SOURCE, 'g');
    const times: number[] = [];
    let lastEnd = 0;
    let match: RegExpExecArray | null;
    while ((match = stamps.exec(line)) !== null) {
      times.push(stampToSeconds(match[1] ?? '0', match[2] ?? '0', match[3]));
      lastEnd = stamps.lastIndex;
    }
    if (times.length === 0) continue;

    const text = line.slice(lastEnd).trim();
    for (const time of times) entries.push({ time, text });
  }

  entries.sort((a, b) => a.time - b.time);

  const lines: LyricLine[] = [];
  for (let index = 0; index < entries.length; ) {
    const head = entries[index];
    if (!head) break;
    const group: Entry[] = [head];
    let next = index + 1;
    while (next < entries.length && Math.abs((entries[next]?.time ?? 0) - head.time) < SAME_TIME_EPSILON) {
      const candidate = entries[next];
      if (candidate) group.push(candidate);
      next += 1;
    }
    index = next;

    const primary = group[0]?.text ?? '';
    const translation = group.slice(1).map((entry) => entry.text).find((text) => text !== '' && text !== primary);
    const startSec = Math.max(0, head.time - offsetMs / 1000);
    lines.push({
      startSec,
      endSec: 0,
      text: primary,
      translation: translation ?? null,
      agent: 'none',
      backing: [],
      syllables: [],
    });
  }

  fillLineEnds(lines);
  return { format: 'lrc', lines, hasSyllables: false };
}
