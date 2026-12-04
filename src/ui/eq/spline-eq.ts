// Interactive spline EQ. Draws the summed response as a Catmull-Rom spline over translucent per-band
// curves, at 60 fps when visible. Gestures are routed by pointer count and timing:
//   drag node         → frequency and gain (parametric), gain only (graphic)
//   two-finger pinch  → Q on the selected node
//   mouse wheel       → Q on the node under the pointer
//   double-tap node   → gain 0.0 dB
//   long-press node   → filter type and L / R / L+R routing menu
//   double-tap empty  → toggle ±15 dB / ±6 dB zoom
//   swipe-draw (graphic mode, empty or node) → paints band gains along the stroke
import { BAND_GAIN_RANGE_DB, type BandSpec } from '../../dsp/bands';
import type { FilterType } from '../../dsp/biquad';
import type { ChainState } from '../../worklets/state';
import { el } from '../dom';
import {
  PASS_TYPES,
  buildResponseModel,
  catmullRomSegments,
  dragBand,
  freqToX,
  gainToY,
  hitTestNode,
  knotsFor,
  logFrequencyGrid,
  nextZoomRange,
  nodePoint,
  paintGraphic,
  resetBandGain,
  scaleQ,
  wheelFactor,
  type ResponseModel,
} from './curve-model';
import { FILTER_TYPE_LABELS, ROUTING_LABELS } from './labels';

export interface SplineEqOptions {
  getState(): ChainState;
  // commit=false while a gesture is in progress; commit=true on release, so one gesture is one update.
  onBands(bands: BandSpec[], commit: boolean): void;
  onSelect?(index: number | null): void;
}

const DOUBLE_TAP_MS = 300;
const LONG_PRESS_MS = 450;
const MOVE_SLOP_PX = 6;
const BAND_HUE_STEP = 37;

interface Drag {
  pointerId: number;
  index: number;
  startX: number;
  startY: number;
  moved: boolean;
  original: BandSpec[];
  bands: BandSpec[];
}

interface Paint {
  pointerId: number;
  lastX: number;
  bands: BandSpec[];
  moved: boolean;
}

interface Pinch {
  index: number;
  lastDistance: number;
}

interface TapRecord {
  index: number | null;
  time: number;
}

export class SplineEq {
  readonly element: HTMLDivElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly menu: HTMLDivElement;
  private readonly options: SplineEqOptions;
  private readonly pointers = new Map<number, { x: number; y: number }>();
  private readonly freqs = logFrequencyGrid();
  private readonly resizeObserver: ResizeObserver;
  private cssWidth = 0;
  private cssHeight = 0;
  private rangeDb: number = BAND_GAIN_RANGE_DB.max;
  private selected: number | null = null;
  private drag: Drag | null = null;
  private paint: Paint | null = null;
  private pinch: Pinch | null = null;
  private lastTap: TapRecord | null = null;
  private longPressTimer: ReturnType<typeof setTimeout> | null = null;
  private longPressFired = false;
  private pressStart = { x: 0, y: 0 };
  private tapCandidate: { pointerId: number; index: number | null; moved: boolean } | null = null;
  private cachedState: ChainState | null = null;
  private cachedModel: ResponseModel | null = null;
  private frame: number | null = null;
  private menuIndex: number | null = null;

  constructor(options: SplineEqOptions) {
    this.options = options;
    this.element = el('div', 'spline-eq');
    this.canvas = el('canvas', 'spline-canvas');
    this.canvas.setAttribute('data-testid', 'spline-canvas');
    this.canvas.setAttribute('role', 'img');
    this.canvas.setAttribute('aria-label', 'Equalizer response curve. Drag a node to change frequency and gain.');
    this.canvas.style.touchAction = 'none';
    const context = this.canvas.getContext('2d');
    if (!context) throw new Error('Canvas 2D is not available');
    this.ctx = context;

    this.menu = el('div', 'eq-menu glass');
    this.menu.hidden = true;
    this.menu.setAttribute('data-testid', 'eq-menu');
    this.menu.setAttribute('role', 'menu');
    this.element.append(this.canvas, this.menu);

    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    this.canvas.addEventListener('pointermove', this.onPointerMove);
    this.canvas.addEventListener('pointerup', this.onPointerUp);
    this.canvas.addEventListener('pointercancel', this.onPointerUp);
    this.canvas.addEventListener('wheel', this.onWheel, { passive: false });

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.canvas);
    this.resize();
    this.startLoop();
  }

  get zoomDb(): number {
    return this.rangeDb;
  }

  get selectedIndex(): number | null {
    return this.selected;
  }

  select(index: number | null): void {
    this.selected = index;
    this.options.onSelect?.(index);
  }

  toggleZoom(): void {
    this.rangeDb = nextZoomRange(this.rangeDb);
    this.canvas.dataset.zoom = String(this.rangeDb);
  }

  dispose(): void {
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
    this.clearLongPress();
    this.resizeObserver.disconnect();
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    this.canvas.removeEventListener('pointermove', this.onPointerMove);
    this.canvas.removeEventListener('pointerup', this.onPointerUp);
    this.canvas.removeEventListener('pointercancel', this.onPointerUp);
    this.canvas.removeEventListener('wheel', this.onWheel);
  }

  private resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    const width = Math.max(1, Math.round(rect.width));
    const height = Math.max(1, Math.round(rect.height || 220));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.cssWidth = width;
    this.cssHeight = height;
    this.canvas.width = Math.round(width * dpr);
    this.canvas.height = Math.round(height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  private startLoop(): void {
    const tick = (): void => {
      this.draw();
      this.frame = requestAnimationFrame(tick);
    };
    this.frame = requestAnimationFrame(tick);
  }

  private model(state: ChainState): ResponseModel {
    if (state !== this.cachedState || !this.cachedModel) {
      this.cachedState = state;
      this.cachedModel = buildResponseModel(state, 48000, this.freqs);
    }
    return this.cachedModel;
  }

  private local(event: PointerEvent | WheelEvent): { x: number; y: number } {
    const rect = this.canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    const point = this.local(event);
    this.pointers.set(event.pointerId, point);
    this.canvas.setPointerCapture(event.pointerId);
    const state = this.options.getState();
    const bands = state.bands;

    if (this.pointers.size === 2) {
      this.cancelGestures();
      const [a, b] = [...this.pointers.values()];
      const midpoint = { x: ((a?.x ?? 0) + (b?.x ?? 0)) / 2, y: ((a?.y ?? 0) + (b?.y ?? 0)) / 2 };
      const index = this.selected ?? hitTestNode(bands, midpoint.x, midpoint.y, this.cssWidth, this.cssHeight, this.rangeDb, 40);
      if (index === null || !bands[index]) return;
      this.pinch = { index, lastDistance: distance(a, b) };
      this.select(index);
      return;
    }
    if (this.pointers.size > 2) return;

    this.pressStart = { x: point.x, y: point.y };
    this.longPressFired = false;
    const hit = hitTestNode(bands, point.x, point.y, this.cssWidth, this.cssHeight, this.rangeDb);
    this.select(hit);
    this.closeMenu();
    this.tapCandidate = { pointerId: event.pointerId, index: hit, moved: false };

    if (state.eqMode === 'graphic') {
      this.paint = { pointerId: event.pointerId, lastX: point.x, bands, moved: false };
    } else if (hit !== null) {
      this.drag = { pointerId: event.pointerId, index: hit, startX: point.x, startY: point.y, moved: false, original: bands, bands };
    }
    if (hit !== null) this.armLongPress(hit);
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    if (!this.pointers.has(event.pointerId)) return;
    const point = this.local(event);
    this.pointers.set(event.pointerId, point);
    const state = this.options.getState();
    if (this.tapCandidate?.pointerId === event.pointerId && !this.tapCandidate.moved) {
      if (Math.hypot(point.x - this.pressStart.x, point.y - this.pressStart.y) >= MOVE_SLOP_PX) {
        this.tapCandidate.moved = true;
      }
    }

    if (this.pinch && this.pointers.size === 2) {
      const pinch = this.pinch;
      const [a, b] = [...this.pointers.values()];
      const current = distance(a, b);
      if (pinch.lastDistance > 0 && current > 0) {
        const index = pinch.index;
        const factor = current / pinch.lastDistance;
        const bands = state.bands.map((band, i) => (i === index ? scaleQ(band, factor) : band));
        pinch.lastDistance = current;
        this.options.onBands(bands, false);
      }
      return;
    }

    if (this.drag && this.drag.pointerId === event.pointerId) {
      const moved = Math.hypot(point.x - this.drag.startX, point.y - this.drag.startY) >= MOVE_SLOP_PX;
      if (moved) {
        this.drag.moved = true;
        this.clearLongPress();
      }
      const bands = this.drag.original.map((band, i) =>
        i === this.drag?.index ? dragBand(band, point.x, point.y, this.cssWidth, this.cssHeight, this.rangeDb) : band,
      );
      this.drag.bands = bands;
      this.options.onBands(bands, false);
      return;
    }

    if (this.paint && this.paint.pointerId === event.pointerId) {
      if (Math.hypot(point.x - this.pressStart.x, point.y - this.pressStart.y) >= MOVE_SLOP_PX) {
        this.paint.moved = true;
        this.clearLongPress();
      }
      const bands = paintGraphic(
        state.bands,
        this.paint.lastX,
        point.x,
        point.y,
        this.cssWidth,
        this.cssHeight,
        this.rangeDb,
      );
      this.paint.lastX = point.x;
      this.paint.bands = bands;
      this.options.onBands(bands, false);
    }
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    if (!this.pointers.has(event.pointerId)) return;
    this.pointers.delete(event.pointerId);
    this.clearLongPress();
    const state = this.options.getState();

    if (this.pinch) {
      if (this.pointers.size < 2) {
        this.pinch = null;
        this.options.onBands(state.bands, true);
      }
      return;
    }

    // Every single-pointer press that stays still is a tap, whether it lands on a node or on empty canvas.
    const candidate = this.tapCandidate?.pointerId === event.pointerId ? this.tapCandidate : null;
    this.tapCandidate = null;
    if (candidate && !candidate.moved && !this.longPressFired) {
      this.handleTap(candidate.index);
    }

    if (this.drag && this.drag.pointerId === event.pointerId) {
      const drag = this.drag;
      this.drag = null;
      if (drag.moved) this.options.onBands(drag.bands, true);
      return;
    }

    if (this.paint && this.paint.pointerId === event.pointerId) {
      const paint = this.paint;
      this.paint = null;
      if (paint.moved) this.options.onBands(paint.bands, true);
    }
  };

  private readonly onWheel = (event: WheelEvent): void => {
    const point = this.local(event);
    const state = this.options.getState();
    const index = hitTestNode(state.bands, point.x, point.y, this.cssWidth, this.cssHeight, this.rangeDb);
    if (index === null) return;
    event.preventDefault();
    const band = state.bands[index];
    if (!band) return;
    this.select(index);
    const bands = state.bands.map((item, i) => (i === index ? scaleQ(item, wheelFactor(event.deltaY)) : item));
    this.options.onBands(bands, true);
  };

  // A release that did not move counts as a tap. Two taps on the same node reset its gain. Two taps on
  // empty canvas toggle the zoom range.
  private handleTap(index: number | null): void {
    const now = performance.now();
    const previous = this.lastTap;
    this.lastTap = { index, time: now };
    if (!previous || now - previous.time > DOUBLE_TAP_MS) return;

    if (index !== null && previous.index === index) {
      const state = this.options.getState();
      const band = state.bands[index];
      if (band) this.options.onBands(state.bands.map((item, i) => (i === index ? resetBandGain(band) : item)), true);
      this.lastTap = null;
      return;
    }
    if (index === null && previous.index === null) {
      this.toggleZoom();
      this.lastTap = null;
    }
  }

  private armLongPress(index: number): void {
    this.clearLongPress();
    this.longPressFired = false;
    this.longPressTimer = setTimeout(() => {
      this.longPressTimer = null;
      if (this.drag?.moved || this.paint?.moved) return;
      this.longPressFired = true;
      this.drag = null;
      this.paint = null;
      this.openMenu(index);
    }, LONG_PRESS_MS);
  }

  private clearLongPress(): void {
    if (this.longPressTimer !== null) clearTimeout(this.longPressTimer);
    this.longPressTimer = null;
  }

  private cancelGestures(): void {
    this.clearLongPress();
    this.drag = null;
    this.paint = null;
  }

  private openMenu(index: number): void {
    const state = this.options.getState();
    const band = state.bands[index];
    if (!band) return;
    this.menuIndex = index;
    this.menu.replaceChildren();

    const typeLabel = el('span', 'eq-menu-label', 'Filter');
    const typeSelect = el('select', 'eq-menu-select');
    typeSelect.setAttribute('aria-label', 'Filter type');
    typeSelect.setAttribute('data-testid', 'eq-menu-type');
    for (const type of Object.keys(FILTER_TYPE_LABELS) as FilterType[]) {
      const option = el('option', undefined, FILTER_TYPE_LABELS[type]);
      option.value = type;
      option.selected = type === band.type;
      typeSelect.append(option);
    }
    typeSelect.addEventListener('change', () => {
      this.updateMenuBand((item) => ({ ...item, type: typeSelect.value as FilterType }));
    });

    const routeRow = el('div', 'eq-menu-routing');
    for (const routing of ['stereo', 'left', 'right'] as const) {
      const button = el('button', 'eq-menu-route', ROUTING_LABELS[routing]);
      button.type = 'button';
      button.setAttribute('role', 'menuitemradio');
      button.setAttribute('aria-checked', String(band.routing === routing));
      button.setAttribute('data-routing', routing);
      button.addEventListener('click', () => this.updateMenuBand((item) => ({ ...item, routing })));
      routeRow.append(button);
    }

    const close = el('button', 'eq-menu-close', 'Done');
    close.type = 'button';
    close.addEventListener('click', () => this.closeMenu());

    this.menu.append(typeLabel, typeSelect, routeRow, close);
    this.menu.hidden = false;
    this.menu.setAttribute('aria-label', 'Band options');
    if (PASS_TYPES.includes(band.type)) typeSelect.focus();
  }

  private updateMenuBand(change: (band: BandSpec) => BandSpec): void {
    if (this.menuIndex === null) return;
    const state = this.options.getState();
    const band = state.bands[this.menuIndex];
    if (!band) return;
    const bands = state.bands.map((item, i) => (i === this.menuIndex ? change(item) : item));
    this.options.onBands(bands, true);
    this.openMenu(this.menuIndex);
  }

  private closeMenu(): void {
    this.menu.hidden = true;
    this.menuIndex = null;
  }

  private draw(): void {
    const ctx = this.ctx;
    const width = this.cssWidth;
    const height = this.cssHeight;
    const state = this.options.getState();
    const model = this.model(state);
    ctx.clearRect(0, 0, width, height);
    // Read-only state for tests and assistive tooling. These values are not used for rendering.
    let gainSum = 0;
    for (const band of state.bands) if (band.enabled) gainSum += band.gainDb;
    this.canvas.dataset.bands = String(state.bands.length);
    this.canvas.dataset.eqMode = state.eqMode;
    this.canvas.dataset.gainSum = gainSum.toFixed(2);
    this.canvas.dataset.zoom = String(this.rangeDb);

    this.drawGrid(width, height);

    model.perBand.forEach((curve, index) => {
      const band = state.bands[index];
      if (!band?.enabled || !state.eqEnabled) return;
      const hue = (200 + index * BAND_HUE_STEP) % 360;
      ctx.beginPath();
      curve.forEach((db, i) => {
        const x = freqToX(model.freqs[i] ?? 20, width);
        const y = gainToY(db, height, this.rangeDb);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = `hsla(${hue}, 80%, 70%, 0.45)`;
      ctx.lineWidth = 1;
      ctx.stroke();
    });

    const knots = knotsFor(model.composite, width, height, this.rangeDb);
    const segments = catmullRomSegments(knots);
    if (segments.length > 0) {
      const first = segments[0]![0];
      ctx.beginPath();
      ctx.moveTo(first.x, first.y);
      for (const [, c1, c2, end] of segments) ctx.bezierCurveTo(c1.x, c1.y, c2.x, c2.y, end.x, end.y);
      ctx.strokeStyle = state.eqEnabled ? '#a5f3fc' : 'rgba(165, 243, 252, 0.3)';
      ctx.lineWidth = 2.5;
      ctx.stroke();
      ctx.lineTo(width, height / 2);
      ctx.lineTo(0, height / 2);
      ctx.closePath();
      ctx.fillStyle = 'rgba(165, 243, 252, 0.12)';
      ctx.fill();
    }

    state.bands.forEach((band, index) => {
      if (!band.enabled) return;
      const node = nodePoint(band, width, height, this.rangeDb);
      const selected = index === this.selected;
      ctx.beginPath();
      ctx.arc(node.x, node.y, selected ? 8 : 6, 0, Math.PI * 2);
      ctx.fillStyle = selected ? '#ffffff' : 'rgba(255, 255, 255, 0.75)';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = `hsl(${(200 + index * BAND_HUE_STEP) % 360}, 80%, 70%)`;
      ctx.stroke();
    });
  }

  private drawGrid(width: number, height: number): void {
    const ctx = this.ctx;
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
    ctx.font = '11px system-ui, sans-serif';
    for (const hz of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) {
      const x = freqToX(hz, width);
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
    const steps = this.rangeDb >= 15 ? [-15, -10, -5, 0, 5, 10, 15] : [-6, -3, 0, 3, 6];
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
    for (const db of steps) {
      const y = gainToY(db, height, this.rangeDb);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
      ctx.fillText(`${db > 0 ? '+' : ''}${db} dB`, 6, y - 3);
    }
  }
}

function distance(a: { x: number; y: number } | undefined, b: { x: number; y: number } | undefined): number {
  if (!a || !b) return 0;
  return Math.hypot(a.x - b.x, a.y - b.y);
}
