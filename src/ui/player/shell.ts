// Liquid Glass player shell: the floating MiniPlayer, the full-screen Now Playing sheet, the
// variable-speed scrubber, the transport, the Quality Badge popover, and the LIMIT indicator.
// All pointer routing goes through the gesture classifiers in ../gestures.
import type { Player, PlayerSnapshot } from '../../audio/player';
import type { TrackRecord } from '../../metadata/types';
import { getArtworkBlob } from '../../persistence/repos';
import { AmbientMesh } from '../../visual/ambient-mesh';
import { paletteFromImage, DEFAULT_PALETTE } from '../../visual/palette';
import type { Oklch } from '../../visual/oklch';
import { el, messageOf } from '../dom';
import { formatDuration } from '../screens/library';
import {
  bindPointer,
  classifyMiniGesture,
  classifyNowPlayingGesture,
  previousAction,
  scrubSpeedFor,
  scrubTarget,
  type PointerGesture,
  type ScrubSpeed,
} from '../gestures';
import { LyricsPanel } from './lyrics-panel';
import { qualityBadge, qualityRows } from './quality';

export interface PlayerShellDeps {
  db: IDBDatabase;
  player: Player;
}

interface ScrubState {
  startSec: number;
  speed: ScrubSpeed;
  targetSec: number;
}

function ariaTime(seconds: number): string {
  return formatDuration(seconds);
}

export function mountPlayerShell(root: HTMLElement, deps: PlayerShellDeps): () => void {
  const { db, player } = deps;
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ---- Mini player -------------------------------------------------------------------------
  const miniArt = el('img', 'mini-art');
  miniArt.alt = '';
  const miniTitle = el('span', 'mini-title');
  const miniArtist = el('span', 'mini-artist');
  const miniPlay = el('button', 'icon-button icon-button--play', 'Play');
  miniPlay.type = 'button';
  miniPlay.setAttribute('data-testid', 'mini-play');
  const miniText = el('div', 'mini-text');
  miniText.append(miniTitle, miniArtist);
  const mini = el('section', 'mini-player glass');
  mini.setAttribute('data-testid', 'mini-player');
  mini.setAttribute('aria-label', 'Now playing mini player. Tap to expand.');
  mini.hidden = true;
  mini.append(miniArt, miniText, miniPlay);

  // ---- Now Playing sheet -------------------------------------------------------------------
  const meshCanvas = el('canvas', 'np-mesh');
  meshCanvas.setAttribute('aria-hidden', 'true');
  const mesh = new AmbientMesh(meshCanvas, { reducedMotion });

  const collapse = el('button', 'icon-button glass', 'Close');
  collapse.type = 'button';
  collapse.setAttribute('aria-label', 'Collapse Now Playing');
  const qualityButton = el('button', 'quality-badge glass', 'Lossy');
  qualityButton.type = 'button';
  qualityButton.setAttribute('data-testid', 'quality-badge');
  qualityButton.setAttribute('aria-expanded', 'false');
  const limitBadge = el('span', 'limit-badge', 'LIMIT');
  limitBadge.hidden = true;
  const header = el('header', 'np-header');
  header.append(collapse, limitBadge, qualityButton);

  const artImage = el('img', 'artwork-img');
  artImage.alt = '';
  const artwork = el('div', 'artwork');
  artwork.append(artImage);
  const hero = el('div', 'np-hero');
  hero.append(artwork);

  const title = el('h2', 'np-title');
  title.setAttribute('data-testid', 'np-title');
  const artist = el('p', 'np-artist');
  const meta = el('div', 'np-meta');
  meta.append(title, artist);

  const scrubber = el('div', 'scrubber glass');
  scrubber.setAttribute('role', 'slider');
  scrubber.setAttribute('aria-label', 'Seek');
  scrubber.setAttribute('aria-valuemin', '0');
  scrubber.setAttribute('aria-valuemax', '0');
  scrubber.setAttribute('aria-valuenow', '0');
  scrubber.setAttribute('data-testid', 'scrubber');
  const scrubFill = el('div', 'scrubber-fill');
  const scrubPreview = el('span', 'scrubber-preview');
  scrubPreview.hidden = true;
  scrubber.append(scrubFill, scrubPreview);

  const elapsed = el('span', 'time time-elapsed', '0:00');
  const remaining = el('span', 'time time-remaining', '–0:00');
  const times = el('div', 'np-times');
  times.append(elapsed, remaining);

  const previous = el('button', 'transport-button', 'Previous');
  previous.type = 'button';
  previous.setAttribute('aria-label', 'Previous');
  const playToggle = el('button', 'transport-button transport-button--play', 'Play');
  playToggle.type = 'button';
  playToggle.setAttribute('data-testid', 'play-toggle');
  const next = el('button', 'transport-button', 'Next');
  next.type = 'button';
  next.setAttribute('aria-label', 'Next');
  const transport = el('div', 'transport glass');
  transport.append(previous, playToggle, next);

  const lyrics = new LyricsPanel({ db, player, palette: () => currentPalette });
  const lyricsSlot = el('div', 'np-lyrics');
  lyricsSlot.append(lyrics.element);

  const popover = el('div', 'quality-popover glass');
  popover.hidden = true;
  popover.setAttribute('data-testid', 'quality-popover');
  popover.setAttribute('role', 'dialog');
  popover.setAttribute('aria-label', 'Audio format');

  const errorLine = el('p', 'np-error');
  errorLine.hidden = true;
  errorLine.setAttribute('role', 'alert');

  const body = el('div', 'np-body');
  body.append(hero, meta, errorLine, scrubber, times, transport, lyricsSlot);

  const sheet = el('section', 'now-playing');
  sheet.setAttribute('data-testid', 'now-playing');
  sheet.setAttribute('aria-label', 'Now Playing');
  sheet.setAttribute('aria-hidden', 'true');
  sheet.append(meshCanvas, header, body, popover);
  root.append(mini, sheet);

  // ---- State -------------------------------------------------------------------------------
  let open = false;
  let currentId: string | null = null;
  let generation = 0;
  let artUrl: string | null = null;
  let currentPalette: readonly Oklch[] = DEFAULT_PALETTE;
  let scrub: ScrubState | null = null;
  let lastPreviousTap = Number.NEGATIVE_INFINITY;
  let shownSecond = -1;

  function setOpen(next: boolean): void {
    open = next;
    sheet.classList.toggle('is-open', next);
    sheet.setAttribute('aria-hidden', String(!next));
    mini.hidden = next || player.track === null;
    if (next) {
      mesh.resize();
      mesh.start();
    } else {
      mesh.stop();
      setPopover(false);
    }
  }

  function setPopover(on: boolean): void {
    popover.hidden = !on;
    qualityButton.setAttribute('aria-expanded', String(on));
    if (on) renderQuality(player.snapshot());
  }

  function renderQuality(snapshot: PlayerSnapshot): void {
    const track = snapshot.track;
    if (!track) return;
    const outputLabel = snapshot.outputId === '' ? 'System default' : 'Selected output';
    const rows = qualityRows(track, snapshot.chain.soundCheckDb, outputLabel);
    popover.replaceChildren(
      ...rows.map((row) => {
        const line = el('div', 'quality-row');
        line.append(el('span', 'quality-label', row.label), el('span', 'quality-value', row.value));
        return line;
      }),
    );
  }

  async function applyTrack(track: TrackRecord | null): Promise<void> {
    const token = ++generation;
    if (artUrl) {
      URL.revokeObjectURL(artUrl);
      artUrl = null;
    }
    if (!track) {
      currentPalette = DEFAULT_PALETTE;
      mesh.setPalette(DEFAULT_PALETTE);
      return;
    }
    title.textContent = track.title;
    artist.textContent = [track.artist, track.album].filter((part) => part !== '').join(' · ');
    miniTitle.textContent = track.title;
    miniArtist.textContent = track.artist;
    await lyrics.setTrack(track);

    let blob: Blob | undefined;
    try {
      blob = track.hasArtwork ? await getArtworkBlob(db, track.id) : undefined;
    } catch (error) {
      console.error('Artwork could not be loaded', messageOf(error));
    }
    if (token !== generation) return;

    if (blob) {
      artUrl = URL.createObjectURL(blob);
      artImage.src = artUrl;
      miniArt.src = artUrl;
      artImage.classList.remove('is-empty');
      miniArt.classList.remove('is-empty');
      try {
        const bitmap = await createImageBitmap(blob);
        if (token !== generation) return;
        currentPalette = paletteFromImage(bitmap);
        bitmap.close();
      } catch {
        currentPalette = DEFAULT_PALETTE;
      }
    } else {
      artImage.removeAttribute('src');
      miniArt.removeAttribute('src');
      artImage.classList.add('is-empty');
      miniArt.classList.add('is-empty');
      currentPalette = DEFAULT_PALETTE;
    }
    mesh.setPalette(currentPalette);
  }

  function renderPlayer(snapshot: PlayerSnapshot): void {
    const track = snapshot.track;
    if (track?.id !== currentId) {
      currentId = track?.id ?? null;
      void applyTrack(track);
    }
    mini.hidden = open || track === null;
    const label = snapshot.playing ? 'Pause' : 'Play';
    for (const button of [miniPlay, playToggle]) {
      button.textContent = label;
      button.setAttribute('aria-label', label);
    }
    artwork.classList.toggle('is-playing', snapshot.playing);
    artwork.classList.toggle('is-paused', !snapshot.playing);
    miniArt.classList.toggle('is-playing', snapshot.playing);

    if (track) {
      const badge = qualityBadge(track);
      qualityButton.textContent = badge;
      qualityButton.dataset.quality = badge;
    }
    limitBadge.hidden = !snapshot.limiter.hold;
    if (open && !popover.hidden) renderQuality(snapshot);
    errorLine.textContent = snapshot.error ?? '';
    errorLine.hidden = snapshot.error === null;
  }

  function renderTime(seconds: number, duration: number): void {
    const whole = Math.floor(seconds);
    if (whole === shownSecond) return;
    shownSecond = whole;
    elapsed.textContent = ariaTime(seconds);
    remaining.textContent = `–${ariaTime(Math.max(0, duration - seconds))}`;
  }

  function renderProgress(seconds: number, duration: number): void {
    const fraction = duration > 0 ? Math.min(1, Math.max(0, seconds / duration)) : 0;
    scrubFill.style.transform = `scaleX(${fraction.toFixed(5)})`;
    scrubber.setAttribute('aria-valuemax', String(Math.round(duration)));
    scrubber.setAttribute('aria-valuenow', String(Math.round(seconds)));
    renderTime(seconds, duration);
  }

  // ---- Gestures ----------------------------------------------------------------------------
  const unbindMini = bindPointer(mini, {
    accept: (event) => !(event.target instanceof Element && event.target.closest('button')),
    onEnd: (gesture: PointerGesture) => {
      const action = classifyMiniGesture(gesture.dx, gesture.dy, gesture.durationMs);
      if (action === 'expand') setOpen(true);
      else if (action === 'next') void player.next();
      else if (action === 'previous') void handlePrevious();
    },
  });

  const unbindSheet = bindPointer(sheet, {
    // Buttons inside the header keep their own clicks. Capturing the pointer there would retarget them.
    accept: (event) =>
      event.target instanceof Element &&
      event.target.closest('.np-hero, .np-header, .np-meta') !== null &&
      event.target.closest('button') === null,
    onEnd: (gesture) => {
      if (classifyNowPlayingGesture(gesture.dy, body.scrollTop) === 'collapse') setOpen(false);
    },
  });

  const unbindScrubber = bindPointer(scrubber, {
    onStart: () => {
      const snapshot = player.snapshot();
      scrub = { startSec: snapshot.currentTime, speed: 1, targetSec: snapshot.currentTime };
      scrubPreview.hidden = false;
    },
    onMove: (gesture) => {
      if (!scrub) return;
      const width = scrubber.getBoundingClientRect().width;
      const speed = scrubSpeedFor(gesture.dy);
      scrub.speed = speed;
      scrub.targetSec = scrubTarget(scrub.startSec, gesture.dx, width, player.duration, speed);
      scrubPreview.textContent = `${ariaTime(scrub.targetSec)} · ${speed}×`;
      renderProgress(scrub.targetSec, player.duration);
    },
    onEnd: (gesture) => {
      if (!scrub) return;
      const width = scrubber.getBoundingClientRect().width;
      const duration = player.duration;
      const moved = Math.hypot(gesture.dx, gesture.dy) >= 8;
      let target = scrub.targetSec;
      if (!moved && width > 0 && duration > 0) {
        const rect = scrubber.getBoundingClientRect();
        target = Math.min(duration, Math.max(0, ((gesture.x - rect.left) / rect.width) * duration));
      }
      player.seek(target);
      scrub = null;
      scrubPreview.hidden = true;
    },
  });

  async function handlePrevious(): Promise<void> {
    const now = performance.now();
    const action = previousAction(player.currentTime, now - lastPreviousTap);
    lastPreviousTap = now;
    if (action === 'previous') await player.previous();
    else player.seek(0);
  }

  // ---- Controls ----------------------------------------------------------------------------
  const onPlayPress = (): void => {
    void player.toggle();
  };
  miniPlay.addEventListener('click', onPlayPress);
  playToggle.addEventListener('click', onPlayPress);
  next.addEventListener('click', () => void player.next());
  previous.addEventListener('click', () => void handlePrevious());
  collapse.addEventListener('click', () => setOpen(false));
  qualityButton.addEventListener('click', () => setPopover(popover.hidden));
  const onDocumentPointerDown = (event: PointerEvent): void => {
    const target = event.target;
    if (popover.hidden || !(target instanceof Node)) return;
    if (popover.contains(target) || qualityButton.contains(target)) return;
    setPopover(false);
  };
  const onDocumentKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return;
    if (!popover.hidden) setPopover(false);
    else if (open) setOpen(false);
  };
  document.addEventListener('pointerdown', onDocumentPointerDown);
  document.addEventListener('keydown', onDocumentKeyDown);

  // ---- Frame loop --------------------------------------------------------------------------
  let frame: number | null = null;
  const tick = (): void => {
    const snapshot = player.snapshot();
    const shown = scrub ? scrub.targetSec : snapshot.currentTime;
    renderProgress(shown, snapshot.duration);
    if (open) lyrics.update(shown);
    frame = requestAnimationFrame(tick);
  };
  frame = requestAnimationFrame(tick);

  const unsubscribe = player.subscribe(() => renderPlayer(player.snapshot()));
  renderPlayer(player.snapshot());

  return () => {
    unsubscribe();
    unbindMini();
    unbindSheet();
    unbindScrubber();
    document.removeEventListener('pointerdown', onDocumentPointerDown);
    document.removeEventListener('keydown', onDocumentKeyDown);
    if (frame !== null) cancelAnimationFrame(frame);
    mesh.stop();
    lyrics.dispose();
    if (artUrl) URL.revokeObjectURL(artUrl);
  };
}
