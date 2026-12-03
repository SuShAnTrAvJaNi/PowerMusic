// Kinetic lyrics: the Z1 scroll list, sweep, focal blur, manual scroll with the Sync pill, inline
// translations, tap-to-seek, long-press lyric card selection, and .lrc / .ttml import.
import type { Player } from '../../audio/player';
import type { TrackRecord } from '../../metadata/types';
import { renderLyricCard } from '../../lyrics/card';
import { isValidCardSelection, focalBlurPx, lineIndexAt, syllableProgress, type LyricsDocument } from '../../lyrics/model';
import { parseLrc } from '../../lyrics/lrc';
import { parseTtml } from '../../lyrics/ttml';
import { getLyrics, putLyrics } from '../../persistence/repos';
import type { Oklch } from '../../visual/oklch';
import { el, messageOf, setStatus } from '../dom';

const LONG_PRESS_MS = 450;
const LONG_PRESS_MOVE_PX = 6;
const PROGRAMMATIC_SCROLL_MS = 700;

export interface LyricsPanelDeps {
  db: IDBDatabase;
  player: Player;
  palette: () => readonly Oklch[];
}

export function detectLyricsFormat(fileName: string, text: string): 'lrc' | 'ttml' {
  if (/\.(ttml|xml)$/i.test(fileName) || /<tt[\s>]/.test(text)) return 'ttml';
  return 'lrc';
}

export function parseLyrics(format: 'lrc' | 'ttml', text: string): LyricsDocument {
  return format === 'ttml' ? parseTtml(text) : parseLrc(text);
}

export class LyricsPanel {
  readonly element: HTMLElement;

  private readonly deps: LyricsPanelDeps;
  private readonly scroller: HTMLElement;
  private readonly list: HTMLOListElement;
  private readonly empty: HTMLParagraphElement;
  private readonly pill: HTMLButtonElement;
  private readonly translateButton: HTMLButtonElement;
  private readonly shareButton: HTMLButtonElement;
  private readonly sharingBar: HTMLElement;
  private readonly sharingCount: HTMLSpanElement;
  private readonly cardButton: HTMLButtonElement;
  private readonly importInput: HTMLInputElement;

  private track: TrackRecord | null = null;
  private doc: LyricsDocument | null = null;
  private generation = 0;
  private lineNodes: HTMLLIElement[] = [];
  private syllableNodes: HTMLSpanElement[][] = [];
  private activeIndex = -1;
  private manual = false;
  private programmatic = false;
  private programmaticTimer: ReturnType<typeof setTimeout> | null = null;
  private translationsOn = false;
  private sharing = false;
  private selection: number[] = [];

  constructor(deps: LyricsPanelDeps) {
    this.deps = deps;

    this.translateButton = el('button', 'chip', '文A');
    this.translateButton.type = 'button';
    this.translateButton.setAttribute('aria-pressed', 'false');
    this.translateButton.setAttribute('aria-label', 'Show translations');

    const importLabel = el('label', 'chip', 'Import');
    this.importInput = el('input', 'visually-hidden');
    this.importInput.type = 'file';
    this.importInput.accept = '.lrc,.ttml,.xml,text/plain';
    importLabel.append(this.importInput);

    this.shareButton = el('button', 'chip', 'Share card');
    this.shareButton.type = 'button';
    this.shareButton.setAttribute('aria-pressed', 'false');

    const toolbar = el('div', 'lyrics-toolbar');
    toolbar.append(this.translateButton, importLabel, this.shareButton);

    this.list = el('ol', 'lyrics-list');
    this.list.setAttribute('data-testid', 'lyrics-list');
    this.empty = el('p', 'lyrics-empty', 'No lyrics for this track. Import an .lrc or .ttml file.');
    this.scroller = el('div', 'lyrics-scroll');
    this.scroller.append(this.list, this.empty);

    this.pill = el('button', 'sync-pill', 'Sync');
    this.pill.type = 'button';
    this.pill.hidden = true;

    this.sharingCount = el('span', 'sharing-count', 'Select up to 5 consecutive lines');
    this.cardButton = el('button', 'chip chip--primary', 'Create card PNG');
    this.cardButton.type = 'button';
    this.cardButton.disabled = true;
    const doneButton = el('button', 'chip', 'Done');
    doneButton.type = 'button';
    this.sharingBar = el('div', 'sharing-bar');
    this.sharingBar.hidden = true;
    this.sharingBar.append(this.sharingCount, this.cardButton, doneButton);

    this.element = el('section', 'lyrics');
    this.element.setAttribute('aria-label', 'Lyrics');
    this.element.append(toolbar, this.scroller, this.pill, this.sharingBar);

    this.scroller.addEventListener('scroll', () => this.onScroll());
    this.pill.addEventListener('click', () => this.resumeFollow());
    this.translateButton.addEventListener('click', () => this.toggleTranslations());
    this.shareButton.addEventListener('click', () => this.setSharing(!this.sharing));
    doneButton.addEventListener('click', () => this.setSharing(false));
    this.cardButton.addEventListener('click', () => void this.createCard());
    this.importInput.addEventListener('change', () => void this.importSelected());
  }

  async setTrack(track: TrackRecord | null): Promise<void> {
    const generation = ++this.generation;
    this.track = track;
    this.doc = null;
    this.activeIndex = -1;
    this.setSharing(false);
    this.render();
    if (!track) return;

    try {
      const record = await getLyrics(this.deps.db, track.id);
      if (generation !== this.generation) return;
      if (record) {
        this.doc = parseLyrics(record.format, record.text);
      }
    } catch (error) {
      setStatus(`Lyrics could not be loaded: ${messageOf(error)}`, 'error');
    }
    if (generation === this.generation) this.render();
  }

  // Called once per animation frame while the sheet is open.
  update(timeSec: number): void {
    const doc = this.doc;
    if (!doc || doc.lines.length === 0) return;
    const index = lineIndexAt(doc.lines, timeSec);

    if (index !== this.activeIndex) {
      this.lineNodes[this.activeIndex]?.classList.remove('is-active');
      this.activeIndex = index;
      this.resetSweeps(index);
      if (index >= 0) {
        this.lineNodes[index]?.classList.add('is-active');
        if (!this.manual) this.scrollToActive();
      }
    }

    this.lineNodes.forEach((node, lineIndex) => {
      const distance = index < 0 ? lineIndex + 1 : Math.abs(lineIndex - index);
      const blur = focalBlurPx(distance);
      node.style.filter = blur > 0 ? `blur(${blur.toFixed(2)}px)` : '';
    });

    if (index >= 0) {
      const line = doc.lines[index];
      const spans = this.syllableNodes[index] ?? [];
      if (line) {
        const progress = syllableProgress(line.syllables, timeSec);
        spans.forEach((span, position) => {
          span.style.setProperty('--p', (progress[position] ?? 0).toFixed(3));
        });
      }
    }
  }

  dispose(): void {
    if (this.programmaticTimer !== null) clearTimeout(this.programmaticTimer);
    this.generation += 1;
  }

  private render(): void {
    this.list.replaceChildren();
    this.lineNodes = [];
    this.syllableNodes = [];
    this.activeIndex = -1;
    this.manual = false;
    this.pill.hidden = true;

    const doc = this.doc;
    this.empty.hidden = doc !== null && doc.lines.length > 0;
    if (!doc || doc.lines.length === 0) {
      if (this.track) this.empty.textContent = 'No lyrics for this track. Import an .lrc or .ttml file.';
      else this.empty.textContent = 'Play a track to see its lyrics.';
      return;
    }

    doc.lines.forEach((line, index) => {
      const item = el('li', 'lyric-line');
      item.dataset.index = String(index);
      item.dataset.agent = line.agent;
      item.setAttribute('data-testid', 'lyric-line');

      const spans: HTMLSpanElement[] = [];
      if (line.syllables.length > 0) {
        for (const syllable of line.syllables) {
          const span = el('span', 'syl', syllable.text);
          spans.push(span);
          item.append(span);
        }
      } else {
        item.append(el('span', 'syl syl--blank', '•'));
      }
      if (line.translation) item.append(el('span', 'lyric-translation', line.translation));
      if (line.backing.length > 0) {
        item.append(el('span', 'lyric-backing', line.backing.map((syllable) => syllable.text).join('').trim()));
      }

      this.attachLineGestures(item, index);
      this.lineNodes.push(item);
      this.syllableNodes.push(spans);
      this.list.append(item);
    });
    this.list.classList.toggle('show-translations', this.translationsOn);
  }

  private resetSweeps(activeIndex: number): void {
    this.syllableNodes.forEach((spans, index) => {
      const value = activeIndex < 0 || index > activeIndex ? '0' : '1';
      for (const span of spans) span.style.setProperty('--p', value);
    });
  }

  private attachLineGestures(item: HTMLLIElement, index: number): void {
    let pressTimer: ReturnType<typeof setTimeout> | null = null;
    let pressX = 0;
    let pressY = 0;
    let longPressFired = false;

    const cancel = (): void => {
      if (pressTimer !== null) clearTimeout(pressTimer);
      pressTimer = null;
    };

    item.addEventListener('pointerdown', (event) => {
      longPressFired = false;
      pressX = event.clientX;
      pressY = event.clientY;
      cancel();
      pressTimer = setTimeout(() => {
        pressTimer = null;
        longPressFired = true;
        this.setSharing(true);
        this.toggleSelection(index);
      }, LONG_PRESS_MS);
    });
    item.addEventListener('pointermove', (event) => {
      if (Math.hypot(event.clientX - pressX, event.clientY - pressY) > LONG_PRESS_MOVE_PX) cancel();
    });
    item.addEventListener('pointerup', cancel);
    item.addEventListener('pointercancel', cancel);
    item.addEventListener('click', () => {
      if (longPressFired) {
        longPressFired = false;
        return;
      }
      if (this.sharing) {
        this.toggleSelection(index);
        return;
      }
      const line = this.doc?.lines[index];
      if (line) this.deps.player.seek(line.startSec);
    });
  }

  private scrollToActive(): void {
    const node = this.lineNodes[this.activeIndex];
    if (!node) return;
    this.programmatic = true;
    if (this.programmaticTimer !== null) clearTimeout(this.programmaticTimer);
    this.programmaticTimer = setTimeout(() => {
      this.programmatic = false;
    }, PROGRAMMATIC_SCROLL_MS);
    const top = node.offsetTop - (this.scroller.clientHeight - node.offsetHeight) / 2;
    this.scroller.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
  }

  private onScroll(): void {
    if (this.programmatic || this.doc === null) return;
    if (!this.manual) {
      this.manual = true;
      this.pill.hidden = false;
    }
  }

  private resumeFollow(): void {
    this.manual = false;
    this.pill.hidden = true;
    this.scrollToActive();
  }

  private toggleTranslations(): void {
    this.translationsOn = !this.translationsOn;
    this.translateButton.setAttribute('aria-pressed', String(this.translationsOn));
    this.list.classList.toggle('show-translations', this.translationsOn);
  }

  private setSharing(on: boolean): void {
    this.sharing = on;
    if (!on) this.selection = [];
    this.shareButton.setAttribute('aria-pressed', String(on));
    this.sharingBar.hidden = !on;
    this.element.classList.toggle('is-sharing', on);
    this.lineNodes.forEach((node) => node.classList.remove('is-selected'));
    this.refreshSelection();
  }

  private toggleSelection(index: number): void {
    const has = this.selection.includes(index);
    let next: number[];
    if (has) {
      next = this.selection.filter((value) => value !== index);
      if (next.length > 0 && !isValidCardSelection(next)) {
        setStatus('Deselect lines from either end of the selection.', 'error');
        return;
      }
    } else {
      next = [...this.selection, index].sort((a, b) => a - b);
      if (!isValidCardSelection(next)) {
        setStatus('Select up to 5 consecutive lines.', 'error');
        return;
      }
    }
    this.selection = next;
    this.refreshSelection();
  }

  private refreshSelection(): void {
    this.lineNodes.forEach((node, index) => {
      node.classList.toggle('is-selected', this.selection.includes(index));
    });
    const count = this.selection.length;
    this.sharingCount.textContent = count === 0 ? 'Select up to 5 consecutive lines' : `${count} line${count === 1 ? '' : 's'} selected`;
    this.cardButton.disabled = !isValidCardSelection(this.selection);
  }

  private async createCard(): Promise<void> {
    const track = this.track;
    const doc = this.doc;
    if (!track || !doc || !isValidCardSelection(this.selection)) return;
    const lines = this.selection.map((index) => doc.lines[index]?.text ?? '').filter((text) => text !== '');
    if (lines.length === 0) {
      setStatus('Selected lines have no text to show.', 'error');
      return;
    }
    try {
      setStatus('Rendering lyric card…');
      const blob = await renderLyricCard({
        lines,
        title: track.title,
        artist: track.artist,
        palette: this.deps.palette(),
      });
      const url = URL.createObjectURL(blob);
      const anchor = el('a');
      anchor.href = url;
      anchor.download = `${track.title.replace(/[\\/:*?"<>|]+/g, '_') || 'lyrics'} lyric card.png`;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      setStatus('Lyric card saved.');
    } catch (error) {
      setStatus(`Lyric card failed: ${messageOf(error)}`, 'error');
    }
  }

  private async importSelected(): Promise<void> {
    const file = this.importInput.files?.[0];
    this.importInput.value = '';
    const track = this.track;
    if (!file || !track) return;
    try {
      const text = await file.text();
      const format = detectLyricsFormat(file.name, text);
      const doc = parseLyrics(format, text);
      if (doc.lines.length === 0) throw new Error('No timed lines were found in that file');
      await putLyrics(this.deps.db, { trackId: track.id, format, text });
      if (this.track?.id !== track.id) return;
      this.doc = doc;
      this.render();
      setStatus(`Imported ${doc.lines.length} lyric lines.`);
    } catch (error) {
      setStatus(`Lyrics import failed: ${messageOf(error)}`, 'error');
    }
  }
}
