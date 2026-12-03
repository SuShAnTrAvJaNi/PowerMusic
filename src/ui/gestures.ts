// Conflict-free pointer gesture router. Classification is pure and works on finished gestures, so
// a tap, a swipe, and a drag never fire together. The binder tracks one pointer at a time, and a
// second finger cancels the gesture. Thresholds come from the blueprint, section 5.

export const GESTURE = {
  tapMaxMoveDeltaPx: 8,
  tapMaxDurationMs: 300,
  swipeMinXPx: 48,
  swipeMinYPx: 40,
  nowPlayingCollapsePx: 60,
  previousRestartSec: 3,
  doubleTapMs: 300,
} as const;

export type MiniAction = 'expand' | 'next' | 'previous' | 'none';

export function classifyMiniGesture(dx: number, dy: number, durationMs: number): MiniAction {
  const absX = Math.abs(dx);
  const absY = Math.abs(dy);
  if (absX > GESTURE.swipeMinXPx && absX > 2 * absY) return dx < 0 ? 'next' : 'previous';
  if (dy < -GESTURE.swipeMinYPx && absY > 2 * absX) return 'expand';
  if (Math.hypot(dx, dy) < GESTURE.tapMaxMoveDeltaPx && durationMs < GESTURE.tapMaxDurationMs) return 'expand';
  return 'none';
}

// Now Playing collapses on a downward drag, but only when the lyrics or queue is scrolled to top.
export function classifyNowPlayingGesture(dy: number, scrollTop: number): 'collapse' | 'none' {
  return dy > GESTURE.nowPlayingCollapsePx && scrollTop <= 0 ? 'collapse' : 'none';
}

export type ScrubSpeed = 1 | 0.5 | 0.25 | 0.1;

// Dragging further down the scrub bar slows the seek: 1.0x, 0.5x, 0.25x, then 0.1x for fine work.
export function scrubSpeedFor(downwardPx: number): ScrubSpeed {
  const drop = Math.max(0, downwardPx);
  if (drop < 30) return 1;
  if (drop < 75) return 0.5;
  if (drop < 125) return 0.25;
  return 0.1;
}

// Target position for a horizontal scrub. A full-width drag covers the whole track at 1.0x.
export function scrubTarget(
  startSec: number,
  dxPx: number,
  trackWidthPx: number,
  durationSec: number,
  speed: ScrubSpeed,
): number {
  if (trackWidthPx <= 0 || durationSec <= 0) return startSec;
  const delta = (dxPx / trackWidthPx) * durationSec * speed;
  return Math.min(durationSec, Math.max(0, startSec + delta));
}

// Previous button: a double tap always goes to the previous track. A single tap goes back before
// 3 s and restarts the current track at or after 3 s.
export function previousAction(currentTimeSec: number, msSincePreviousTap: number): 'previous' | 'restart' {
  if (msSincePreviousTap < GESTURE.doubleTapMs) return 'previous';
  return currentTimeSec < GESTURE.previousRestartSec ? 'previous' : 'restart';
}

export interface PointerGesture {
  dx: number;
  dy: number;
  // Absolute client position of the pointer at the time of the event.
  x: number;
  y: number;
  durationMs: number;
  target: EventTarget | null;
}

export interface PointerBinding {
  onStart?: (event: PointerEvent) => void;
  onMove?: (gesture: PointerGesture) => void;
  onEnd: (gesture: PointerGesture) => void;
  // Return false to ignore a press, for example when it starts on an interactive child.
  accept?: (event: PointerEvent) => boolean;
}

// Attaches a single-pointer tracker. Multi-touch cancels the gesture rather than guessing.
export function bindPointer(element: HTMLElement, binding: PointerBinding): () => void {
  let pointerId: number | null = null;
  let startX = 0;
  let startY = 0;
  let startTime = 0;
  let startTarget: EventTarget | null = null;

  const current = (event: PointerEvent): PointerGesture => ({
    dx: event.clientX - startX,
    dy: event.clientY - startY,
    x: event.clientX,
    y: event.clientY,
    durationMs: performance.now() - startTime,
    target: startTarget,
  });

  const onDown = (event: PointerEvent): void => {
    if (pointerId !== null) {
      pointerId = null;
      return;
    }
    if (binding.accept && !binding.accept(event)) return;
    pointerId = event.pointerId;
    startX = event.clientX;
    startY = event.clientY;
    startTime = performance.now();
    startTarget = event.target;
    element.setPointerCapture(event.pointerId);
    binding.onStart?.(event);
  };

  const onMove = (event: PointerEvent): void => {
    if (event.pointerId !== pointerId) return;
    binding.onMove?.(current(event));
  };

  const finish = (event: PointerEvent, cancelled: boolean): void => {
    if (event.pointerId !== pointerId) return;
    pointerId = null;
    if (element.hasPointerCapture(event.pointerId)) element.releasePointerCapture(event.pointerId);
    if (cancelled) return;
    binding.onEnd(current(event));
  };

  const onUp = (event: PointerEvent): void => finish(event, false);
  const onCancel = (event: PointerEvent): void => finish(event, true);

  element.addEventListener('pointerdown', onDown);
  element.addEventListener('pointermove', onMove);
  element.addEventListener('pointerup', onUp);
  element.addEventListener('pointercancel', onCancel);

  return () => {
    element.removeEventListener('pointerdown', onDown);
    element.removeEventListener('pointermove', onMove);
    element.removeEventListener('pointerup', onUp);
    element.removeEventListener('pointercancel', onCancel);
  };
}
