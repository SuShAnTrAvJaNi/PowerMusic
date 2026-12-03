// Shared lyric model for LRC (line timing) and TTML (syllable timing). The renderer, the sweep
// animation, and the lyric card all read from this structure.

export type LyricsFormat = 'lrc' | 'ttml';

export interface Syllable {
  startSec: number;
  endSec: number;
  text: string;
}

export interface LyricLine {
  startSec: number;
  endSec: number;
  text: string;
  translation: string | null;
  // TTML only: v2 lines are aligned to the right (duet second voice).
  agent: 'v1' | 'v2' | 'none';
  // Backing vocals timed alongside the main line (TTML x-bg spans).
  backing: Syllable[];
  // Syllables for the gradient sweep. LRC lines carry a single syllable spanning the line.
  syllables: Syllable[];
}

export interface LyricsDocument {
  format: LyricsFormat;
  lines: LyricLine[];
  hasSyllables: boolean;
}

export const MAX_CARD_LINES = 5;
const FOCAL_BLUR_PER_LINE_PX = 0.6;
const FOCAL_BLUR_MAX_PX = 4;

// Index of the line that is active at time t, or -1 before the first line. Lines are sorted by
// start time, so this is a binary search for the last line that has started.
export function lineIndexAt(lines: readonly LyricLine[], timeSec: number): number {
  let low = 0;
  let high = lines.length - 1;
  let found = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const line = lines[mid];
    if (line && line.startSec <= timeSec) {
      found = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return found;
}

// Progress of each syllable in the gradient sweep, from 0 (not yet sung) to 1 (done).
export function syllableProgress(syllables: readonly Syllable[], timeSec: number): number[] {
  return syllables.map((syllable) => {
    if (syllable.endSec <= syllable.startSec) return timeSec >= syllable.startSec ? 1 : 0;
    const fraction = (timeSec - syllable.startSec) / (syllable.endSec - syllable.startSec);
    return Math.min(1, Math.max(0, fraction));
  });
}

// Distance-based focal blur for lines away from the active line.
export function focalBlurPx(distanceFromActive: number): number {
  if (distanceFromActive <= 0) return 0;
  return Math.min(FOCAL_BLUR_MAX_PX, distanceFromActive * FOCAL_BLUR_PER_LINE_PX);
}

// A lyric-card selection is 1 to 5 distinct, consecutive, ascending line indices.
export function isValidCardSelection(indices: readonly number[]): boolean {
  if (indices.length < 1 || indices.length > MAX_CARD_LINES) return false;
  return indices.every((value, position) => {
    if (!Number.isInteger(value) || value < 0) return false;
    return position === 0 || value === (indices[position - 1] ?? -2) + 1;
  });
}

// Fallback end time for the final line, and for lines whose end is not known.
export function fillLineEnds(lines: LyricLine[], trailingSec = 5): void {
  lines.forEach((line, index) => {
    const next = lines[index + 1];
    if (line.endSec <= line.startSec) {
      line.endSec = next ? next.startSec : line.startSec + trailingSec;
    }
    if (line.syllables.length === 0 && line.text !== '') {
      line.syllables = [{ startSec: line.startSec, endSec: line.endSec, text: line.text }];
    }
  });
}
