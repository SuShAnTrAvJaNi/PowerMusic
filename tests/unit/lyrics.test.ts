import { describe, expect, it } from 'vitest';
import { parseLrc } from '../../src/lyrics/lrc';
import { parseTtml, parseClock } from '../../src/lyrics/ttml';
import { parseXml, decodeEntities } from '../../src/lyrics/xml';
import {
  focalBlurPx,
  isValidCardSelection,
  lineIndexAt,
  syllableProgress,
  type LyricLine,
} from '../../src/lyrics/model';
import { wrapText, layoutCard } from '../../src/lyrics/card';
import { detectLyricsFormat } from '../../src/ui/player/lyrics-panel';

describe('LRC parsing', () => {
  it('reads timestamps, multi-stamp lines, and the offset header', () => {
    const doc = parseLrc(
      ['[ar:Test]', '[offset:500]', '[00:01.00]First line', '[00:04.5][00:09.250]Repeated', '[00:12]Last'].join('\n'),
    );
    expect(doc.format).toBe('lrc');
    expect(doc.lines.map((line) => line.text)).toEqual(['First line', 'Repeated', 'Repeated', 'Last']);
    expect(doc.lines[0]?.startSec).toBeCloseTo(0.5, 6);
    expect(doc.lines[1]?.startSec).toBeCloseTo(4.0, 6);
    expect(doc.lines[3]?.startSec).toBeCloseTo(11.5, 6);
  });

  it('treats a second line with the same stamp as a translation', () => {
    const doc = parseLrc('[00:02.00]Bonjour\n[00:02.00]Hello\n[00:05.00]Merci');
    expect(doc.lines).toHaveLength(2);
    expect(doc.lines[0]).toMatchObject({ text: 'Bonjour', translation: 'Hello' });
    expect(doc.lines[1]?.translation).toBeNull();
  });

  it('fills end times from the next line and keeps lines sorted', () => {
    const doc = parseLrc('[00:10.00]B\n[00:02.00]A');
    expect(doc.lines.map((line) => line.text)).toEqual(['A', 'B']);
    expect(doc.lines[0]?.endSec).toBeCloseTo(10, 6);
    expect(doc.lines[1]?.endSec).toBeCloseTo(15, 6);
  });
});

describe('XML and TTML parsing', () => {
  it('decodes entities and tolerates declarations and comments', () => {
    const root = parseXml('<?xml version="1.0"?><!-- note --><a x="1 &amp; 2">t &lt; u</a>');
    expect(root.attrs.x).toBe('1 & 2');
    expect(root.children).toEqual(['t < u']);
    expect(decodeEntities('&#65;&#x42;')).toBe('AB');
  });

  it('rejects malformed markup', () => {
    expect(() => parseXml('<a><b></a>')).toThrow();
    expect(() => parseXml('<a>')).toThrow();
  });

  it('parses clock values in several forms', () => {
    expect(parseClock('01:02.500')).toBeCloseTo(62.5, 6);
    expect(parseClock('1:00:00.5')).toBeCloseTo(3600.5, 6);
    expect(parseClock('12.5s')).toBeCloseTo(12.5, 6);
    expect(parseClock('nonsense')).toBeNull();
  });

  const sample = `<?xml version="1.0" encoding="UTF-8"?>
<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata">
  <body><div>
    <p begin="00:01.000" end="00:03.000" ttm:agent="v1">
      <span begin="00:01.000" end="00:01.500">Hel</span>
      <span begin="00:01.500" end="00:02.000">lo</span>
      <span ttm:role="x-bg" begin="00:02.000" end="00:03.000">(echo)</span>
      <span ttm:role="x-translation">Bonjour</span>
    </p>
    <p begin="00:04.000" end="00:05.000" ttm:agent="v2">
      <span begin="00:04.000" end="00:05.000">Duet</span>
    </p>
    <p end="00:06.000">no start, skipped</p>
  </div></body>
</tt>`;

  it('reads syllables, agents, backing vocals, and translations', () => {
    const doc = parseTtml(sample);
    expect(doc.format).toBe('ttml');
    expect(doc.lines).toHaveLength(2);
    const first = doc.lines[0]!;
    expect(first.text).toBe('Hello');
    expect(first.agent).toBe('v1');
    expect(first.syllables.map((syllable) => syllable.text)).toEqual(['Hel', 'lo']);
    expect(first.backing.map((syllable) => syllable.text)).toEqual(['(echo)']);
    expect(first.translation).toBe('Bonjour');
    expect(first.endSec).toBeCloseTo(3, 6);
    expect(doc.lines[1]?.agent).toBe('v2');
    expect(doc.hasSyllables).toBe(true);
  });

  it('detects format from file name or content', () => {
    expect(detectLyricsFormat('song.ttml', '')).toBe('ttml');
    expect(detectLyricsFormat('song.txt', '<tt xmlns="x">')).toBe('ttml');
    expect(detectLyricsFormat('song.lrc', '[00:01.00]hi')).toBe('lrc');
  });
});

describe('sweep, focus and selection', () => {
  const lines: LyricLine[] = [
    { startSec: 0, endSec: 2, text: 'a', translation: null, agent: 'none', backing: [], syllables: [] },
    { startSec: 2, endSec: 4, text: 'b', translation: null, agent: 'none', backing: [], syllables: [] },
    { startSec: 4, endSec: 6, text: 'c', translation: null, agent: 'none', backing: [], syllables: [] },
  ];

  it('finds the active line with binary search', () => {
    expect(lineIndexAt(lines, -1)).toBe(-1);
    expect(lineIndexAt(lines, 0)).toBe(0);
    expect(lineIndexAt(lines, 2.5)).toBe(1);
    expect(lineIndexAt(lines, 99)).toBe(2);
    expect(lineIndexAt([], 1)).toBe(-1);
  });

  it('computes per-syllable sweep progress clamped to 0 to 1', () => {
    const syllables = [
      { startSec: 0, endSec: 1, text: 'x' },
      { startSec: 1, endSec: 1, text: 'y' },
    ];
    expect(syllableProgress(syllables, 0.25)).toEqual([0.25, 0]);
    expect(syllableProgress(syllables, 1.5)).toEqual([1, 1]);
    expect(syllableProgress(syllables, -3)).toEqual([0, 0]);
  });

  it('grows focal blur with distance and caps it', () => {
    expect(focalBlurPx(0)).toBe(0);
    expect(focalBlurPx(2)).toBeCloseTo(1.2, 6);
    expect(focalBlurPx(100)).toBe(4);
  });

  it('accepts only 1 to 5 consecutive ascending indices', () => {
    expect(isValidCardSelection([3])).toBe(true);
    expect(isValidCardSelection([3, 4, 5, 6, 7])).toBe(true);
    expect(isValidCardSelection([1, 2, 3, 4, 5, 6])).toBe(false);
    expect(isValidCardSelection([1, 3])).toBe(false);
    expect(isValidCardSelection([])).toBe(false);
    expect(isValidCardSelection([2, 2])).toBe(false);
  });
});

describe('lyric card layout', () => {
  const measure = (text: string, px: number): number => text.length * px * 0.5;

  it('wraps words to the line width and splits overlong words', () => {
    expect(wrapText('one two three four', 90, (text) => text.length * 10)).toEqual(['one two', 'three', 'four']);
    const pieces = wrapText('abcdefghijkl', 50, (text) => text.length * 10);
    expect(pieces.join('')).toBe('abcdefghijkl');
    for (const piece of pieces) expect(piece.length * 10).toBeLessThanOrEqual(50);
  });

  it('shrinks the font until the card text fits', () => {
    const lines = Array.from({ length: 5 }, () => 'word '.repeat(60).trim());
    const layout = layoutCard(lines, 920, measure);
    expect(layout.fontPx).toBeLessThanOrEqual(76);
    expect(layout.fontPx).toBeGreaterThanOrEqual(40);
    // Text height must fit the card's text area (1350 - 2 * 96 - 160 = 998 px), unless the font
    // has already reached its minimum size.
    const height = layout.wrapped.length * layout.fontPx * 1.32;
    expect(layout.fontPx === 40 || height <= 998 + 1e-6).toBe(true);
  });
});
