// Full-screen visualizer: Spectrum Analyzer, Oscilloscope, and Butterchurn (Milkdrop) presets.
// The 2D modes draw from the dual L/R AnalyserNodes on the post-DSP signal. Milkdrop renders on its
// own WebGL canvas, and its code loads only the first time that mode is opened.
// Gestures: a short tap toggles the HUD. A horizontal swipe changes the Milkdrop preset, or the mode
// in the other modes.
import type { Player } from '../audio/player';
import { createMilkdrop, webgl2Available, type MilkdropHandle } from '../visual/milkdrop';
import {
  barsFromBytes,
  drawBars,
  drawScope,
  scopePoints,
  spectrumBinRanges,
  updatePeakCaps,
  type BinRange,
} from '../visual/spectrum';
import { bindPointer, type PointerGesture } from './gestures';
import { el, messageOf } from './dom';

export type VizMode = 'spectrum' | 'scope' | 'milkdrop';
const MODES: readonly VizMode[] = ['spectrum', 'scope', 'milkdrop'];
const MODE_LABELS: Record<VizMode, string> = { spectrum: 'Spectrum', scope: 'Scope', milkdrop: 'Milkdrop' };
const SPECTRUM_BARS = 48;
const TAP_SLOP_PX = 8;
const TAP_MS = 300;
const SWIPE_MIN_PX = 48;

export interface VisualizerOptions {
  player: Player;
}

export interface Visualizer {
  element: HTMLElement;
  open(): void;
  close(): void;
  readonly isOpen: boolean;
  readonly mode: VizMode;
  setMode(mode: VizMode): void;
  dispose(): void;
}

export function mountVisualizer(root: HTMLElement, options: VisualizerOptions): Visualizer {
  const { player } = options;
  const element = el('section', 'visualizer');
  element.setAttribute('data-testid', 'visualizer');
  element.setAttribute('aria-label', 'Visualizer');
  element.hidden = true;

  const canvas2d = el('canvas', 'viz-canvas');
  canvas2d.setAttribute('data-testid', 'viz-canvas');
  const canvasGl = el('canvas', 'viz-canvas viz-canvas--gl');
  canvasGl.hidden = true;
  canvasGl.setAttribute('aria-hidden', 'true');
  const context2d = canvas2d.getContext('2d');
  if (!context2d) throw new Error('Canvas 2D is not available');

  const message = el('p', 'viz-message');
  message.setAttribute('data-testid', 'viz-message');
  message.setAttribute('role', 'status');

  const hud = el('div', 'viz-hud glass');
  hud.setAttribute('data-testid', 'viz-hud');
  const modeButtons = new Map<VizMode, HTMLButtonElement>();
  const modeGroup = el('div', 'eq-segmented');
  modeGroup.setAttribute('role', 'group');
  modeGroup.setAttribute('aria-label', 'Visual mode');
  for (const mode of MODES) {
    const button = el('button', 'eq-toggle', MODE_LABELS[mode]);
    button.type = 'button';
    button.setAttribute('data-testid', `viz-mode-${mode}`);
    button.addEventListener('click', () => setMode(mode));
    modeButtons.set(mode, button);
    modeGroup.append(button);
  }
  const presetPrev = el('button', 'eq-toggle', 'Previous preset');
  presetPrev.type = 'button';
  presetPrev.setAttribute('aria-label', 'Previous preset');
  presetPrev.addEventListener('click', () => stepPreset(-1));
  const presetNext = el('button', 'eq-toggle', 'Next preset');
  presetNext.type = 'button';
  presetNext.setAttribute('aria-label', 'Next preset');
  presetNext.addEventListener('click', () => stepPreset(1));
  const presetName = el('span', 'viz-preset');
  presetName.setAttribute('data-testid', 'viz-preset');
  const closeButton = el('button', 'icon-button glass', 'Close');
  closeButton.type = 'button';
  closeButton.setAttribute('aria-label', 'Close visualizer');
  closeButton.addEventListener('click', () => close());
  hud.append(modeGroup, presetPrev, presetName, presetNext, closeButton);

  element.append(canvas2d, canvasGl, message, hud);
  root.append(element);

  let isOpen = false;
  let mode: VizMode = 'spectrum';
  let frame: number | null = null;
  let milkdrop: MilkdropHandle | null = null;
  let milkdropLoading: Promise<MilkdropHandle> | null = null;
  let milkdropFailed = false;
  let presetIndex = 0;
  let hudVisible = true;
  let ranges: BinRange[] = [];
  let rangesKey = '';
  let freqBytes = new Uint8Array(0);
  let peakLeft = new Float32Array(0);
  let peakRight = new Float32Array(0);
  let lastSpectrumAt: number | null = null;
  let scopeLeft = new Float32Array(0);
  let scopeRight = new Float32Array(0);
  let lastSize = { width: 0, height: 0 };

  function setMessage(text: string | null): void {
    const next = text ?? '';
    if (message.textContent === next && message.hidden === (text === null)) return;
    message.textContent = next;
    message.hidden = text === null;
  }

  function resize(): void {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const width = Math.max(1, Math.round(window.innerWidth));
    const height = Math.max(1, Math.round(window.innerHeight));
    if (width === lastSize.width && height === lastSize.height) return;
    lastSize = { width, height };
    canvas2d.width = Math.round(width * dpr);
    canvas2d.height = Math.round(height * dpr);
    canvas2d.style.width = `${width}px`;
    canvas2d.style.height = `${height}px`;
    context2d?.setTransform(dpr, 0, 0, dpr, 0, 0);
    canvasGl.width = Math.round(width * dpr);
    canvasGl.height = Math.round(height * dpr);
    milkdrop?.setSize(canvasGl.width, canvasGl.height);
  }

  function drawSpectrum(left: AnalyserNode, right: AnalyserNode, sampleRate: number): void {
    const ctx = context2d;
    if (!ctx) return;
    const binCount = left.frequencyBinCount;
    const key = `${binCount}:${sampleRate}`;
    if (key !== rangesKey) {
      rangesKey = key;
      ranges = spectrumBinRanges(binCount, sampleRate, SPECTRUM_BARS);
    }
    if (freqBytes.length !== binCount) freqBytes = new Uint8Array(binCount);
    const width = lastSize.width;
    const height = lastSize.height;
    ctx.clearRect(0, 0, width, height);
    const now = performance.now();
    const dtSec = lastSpectrumAt === null ? 0 : Math.min(0.1, (now - lastSpectrumAt) / 1000);
    lastSpectrumAt = now;
    left.getByteFrequencyData(freqBytes);
    const leftBars = barsFromBytes(freqBytes, ranges);
    peakLeft = updatePeakCaps(peakLeft, leftBars, dtSec);
    drawBars(ctx, leftBars, width, height, 'rgba(165, 243, 252, 0.85)', peakLeft);
    right.getByteFrequencyData(freqBytes);
    const rightBars = barsFromBytes(freqBytes, ranges);
    peakRight = updatePeakCaps(peakRight, rightBars, dtSec);
    ctx.globalAlpha = 0.5;
    drawBars(ctx, rightBars, width, height, 'rgba(244, 114, 182, 0.85)', peakRight);
    ctx.globalAlpha = 1;
  }

  function drawOscilloscope(left: AnalyserNode, right: AnalyserNode): void {
    const ctx = context2d;
    if (!ctx) return;
    const size = left.fftSize;
    if (scopeLeft.length !== size) {
      scopeLeft = new Float32Array(size);
      scopeRight = new Float32Array(size);
    }
    const width = lastSize.width;
    const height = lastSize.height;
    ctx.clearRect(0, 0, width, height);
    left.getFloatTimeDomainData(scopeLeft);
    right.getFloatTimeDomainData(scopeRight);
    drawScope(ctx, scopePoints(scopeLeft, width), height, 'rgba(165, 243, 252, 0.9)');
    drawScope(ctx, scopePoints(scopeRight, width), height, 'rgba(244, 114, 182, 0.9)');
  }

  function loop(): void {
    if (!isOpen) return;
    resize();
    const analysers = player.analyserNodes;
    if (mode === 'milkdrop') {
      milkdrop?.render();
    } else if (analysers) {
      const sampleRate = player.audioContext?.sampleRate ?? 48000;
      if (mode === 'spectrum') drawSpectrum(analysers.left, analysers.right, sampleRate);
      else drawOscilloscope(analysers.left, analysers.right);
    }
    if (!analysers && mode !== 'milkdrop') setMessage('Start playback to see the visuals.');
    else if (mode !== 'milkdrop' || milkdrop) setMessage(null);
    frame = requestAnimationFrame(loop);
  }

  function showMode(): void {
    canvas2d.hidden = mode === 'milkdrop';
    canvasGl.hidden = mode !== 'milkdrop';
    for (const [key, button] of modeButtons) {
      button.setAttribute('aria-pressed', String(key === mode));
    }
    presetPrev.hidden = mode !== 'milkdrop';
    presetNext.hidden = mode !== 'milkdrop';
    presetName.hidden = mode !== 'milkdrop';
    presetName.textContent = milkdrop ? milkdrop.presetNames[presetIndex] ?? '' : '';
    element.dataset.mode = mode;
  }

  async function ensureMilkdrop(): Promise<MilkdropHandle | null> {
    if (milkdrop) return milkdrop;
    if (milkdropFailed) return null;
    if (!milkdropLoading) {
      milkdropLoading = (async () => {
        setMessage('Loading Milkdrop…');
        if (!webgl2Available(canvasGl)) throw new Error('WebGL2 is not available on this device.');
        const audioContext = player.audioContext;
        const output = player.outputNode;
        if (!audioContext) throw new Error('Start playback first.');
        const handle = await createMilkdrop(audioContext, canvasGl);
        if (output) handle.connect(output);
        resize();
        return handle;
      })();
    }
    try {
      milkdrop = await milkdropLoading;
      presetIndex = 0;
      milkdrop.loadPreset(presetIndex, 0);
      showMode();
      return milkdrop;
    } catch (error) {
      milkdropFailed = true;
      setMessage(`Milkdrop is unavailable: ${messageOf(error)}`);
      return null;
    }
  }

  function setMode(next: VizMode): void {
    if (next === 'milkdrop') {
      mode = 'milkdrop';
      showMode();
      void ensureMilkdrop().then((handle) => {
        if (!handle && mode === 'milkdrop') {
          mode = 'spectrum';
          showMode();
        }
      });
      return;
    }
    mode = next;
    showMode();
  }

  function stepPreset(direction: 1 | -1): void {
    if (!milkdrop) return;
    const count = milkdrop.presetNames.length;
    presetIndex = (presetIndex + direction + count) % count;
    milkdrop.loadPreset(presetIndex, 1);
    presetName.textContent = milkdrop.presetNames[presetIndex] ?? '';
  }

  function toggleHud(): void {
    hudVisible = !hudVisible;
    hud.hidden = !hudVisible;
  }

  const unbind = bindPointer(element, {
    accept: (event) => !(event.target instanceof Element && event.target.closest('button') !== null),
    onEnd: (gesture: PointerGesture) => {
      const moved = Math.hypot(gesture.dx, gesture.dy);
      if (moved < TAP_SLOP_PX && gesture.durationMs < TAP_MS) {
        toggleHud();
        return;
      }
      if (Math.abs(gesture.dx) < SWIPE_MIN_PX || Math.abs(gesture.dx) <= 2 * Math.abs(gesture.dy)) return;
      const direction = gesture.dx < 0 ? 1 : -1;
      if (mode === 'milkdrop') {
        stepPreset(direction);
      } else {
        const index = MODES.indexOf(mode);
        const nextIndex = (index + direction + MODES.length) % MODES.length;
        setMode(MODES[nextIndex] ?? 'spectrum');
      }
    },
  });

  function open(): void {
    if (isOpen) return;
    isOpen = true;
    element.hidden = false;
    element.classList.add('is-open');
    lastSize = { width: 0, height: 0 };
    resize();
    showMode();
    frame = requestAnimationFrame(loop);
  }

  function close(): void {
    isOpen = false;
    element.hidden = true;
    element.classList.remove('is-open');
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
  }

  showMode();

  return {
    element,
    open,
    close,
    get isOpen() {
      return isOpen;
    },
    get mode() {
      return mode;
    },
    setMode,
    dispose(): void {
      close();
      unbind();
      milkdrop?.dispose();
      milkdrop = null;
      element.remove();
    },
  };
}
