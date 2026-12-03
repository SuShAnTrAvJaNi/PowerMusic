// TTML parser for syllable-timed lyrics (Apple Music style). Supported:
//  - <p begin end ttm:agent="v1|v2"> lines, with clock times in hh:mm:ss.mmm, mm:ss.mmm, ss.mmm, or 12.5s
//  - <span begin end> syllables, including spaces written as their own spans
//  - ttm:role="x-bg" backing-vocal spans, timed alongside the main line
//  - ttm:role="x-translation" spans for inline translations
// Paragraphs without a usable begin time are skipped.
import { fillLineEnds, type LyricLine, type LyricsDocument, type Syllable } from './model';
import { attrLocal, elementChildren, findAll, localName, parseXml, textOf, type XmlElement } from './xml';

const CLOCK = /^(?:(\d+):)?(?:(\d+):)?(\d+(?:\.\d+)?)s?$/;

export function parseClock(value: string | undefined): number | null {
  if (value === undefined) return null;
  const match = CLOCK.exec(value.trim());
  if (!match) return null;
  const [, first, second, last = '0'] = match;
  const seconds = Number(last);
  if (first !== undefined && second !== undefined) {
    return Number(first) * 3600 + Number(second) * 60 + seconds;
  }
  if (first !== undefined) return Number(first) * 60 + seconds;
  return seconds;
}

function clean(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function timedSpan(span: XmlElement, fallbackStart: number, fallbackEnd: number): Syllable {
  const start = parseClock(span.attrs.begin) ?? fallbackStart;
  const end = parseClock(span.attrs.end) ?? fallbackEnd;
  return { startSec: start, endSec: end, text: textOf(span) };
}

function agentOf(paragraph: XmlElement): LyricLine['agent'] {
  const agent = attrLocal(paragraph, 'agent');
  return agent === 'v1' || agent === 'v2' ? agent : 'none';
}

function parseParagraph(paragraph: XmlElement): LyricLine | null {
  const start = parseClock(paragraph.attrs.begin);
  if (start === null) return null;
  const end = parseClock(paragraph.attrs.end) ?? start;

  const syllables: Syllable[] = [];
  const backing: Syllable[] = [];
  const translations: string[] = [];

  const spans = elementChildren(paragraph).filter((child) => localName(child.name) === 'span');
  if (spans.length === 0) {
    const text = textOf(paragraph);
    if (clean(text) !== '') syllables.push({ startSec: start, endSec: end, text });
  }

  for (const span of spans) {
    const role = attrLocal(span, 'role');
    if (role === 'x-translation') {
      translations.push(clean(textOf(span)));
    } else if (role === 'x-bg') {
      const nested = elementChildren(span).filter((child) => localName(child.name) === 'span');
      if (nested.length === 0) {
        backing.push(timedSpan(span, start, end));
      } else {
        for (const child of nested) backing.push(timedSpan(child, start, end));
      }
    } else {
      syllables.push(timedSpan(span, start, end));
    }
  }

  const text = clean(syllables.map((syllable) => syllable.text).join(''));
  if (text === '' && backing.length === 0) return null;

  const lineEnd = syllables.reduce((latest, syllable) => Math.max(latest, syllable.endSec), end);
  return {
    startSec: start,
    endSec: lineEnd,
    text,
    translation: translations.find((value) => value !== '') ?? null,
    agent: agentOf(paragraph),
    backing,
    syllables,
  };
}

export function parseTtml(source: string): LyricsDocument {
  const root = parseXml(source);
  const lines: LyricLine[] = [];
  for (const paragraph of findAll(root, 'p')) {
    const line = parseParagraph(paragraph);
    if (line) lines.push(line);
  }
  lines.sort((a, b) => a.startSec - b.startSec);
  fillLineEnds(lines);
  return { format: 'ttml', lines, hasSyllables: lines.some((line) => line.syllables.length > 1) };
}
