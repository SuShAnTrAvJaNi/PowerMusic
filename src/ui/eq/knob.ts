// Rotary knob. Dragging vertically turns it. Moving outward from the centre, radially, switches to
// fine adjustment, so the same drag moves the value less the further the pointer is from the knob.
import { clamp } from '../../dsp/bands';
import { el } from '../dom';

export const KNOB_FINE_RADIUS_PX = 40;
export const KNOB_SWEEP_PX = 200;

// Value change for one pointer move. `dy` is positive downward, and `radiusPx` is the pointer's
// distance from the knob centre.
export function knobDelta(dy: number, radiusPx: number, min: number, max: number): number {
  const sensitivity = 1 / (1 + Math.max(0, radiusPx - KNOB_FINE_RADIUS_PX) / KNOB_FINE_RADIUS_PX);
  return -dy * ((max - min) / KNOB_SWEEP_PX) * sensitivity;
}

export interface KnobOptions {
  label: string;
  min: number;
  max: number;
  value: number;
  defaultValue?: number;
  format(value: number): string;
  onChange(value: number, commit: boolean): void;
  testId?: string;
}

export interface Knob {
  element: HTMLDivElement;
  setValue(value: number): void;
  dispose(): void;
}

export function mountKnob(options: KnobOptions): Knob {
  const { min, max } = options;
  let value = clamp(options.value, min, max);
  const defaultValue = options.defaultValue ?? min;

  const root = el('div', 'knob');
  if (options.testId) root.setAttribute('data-testid', options.testId);
  const dial = el('div', 'knob-dial');
  dial.setAttribute('role', 'slider');
  dial.setAttribute('tabindex', '0');
  dial.setAttribute('aria-label', options.label);
  dial.setAttribute('aria-valuemin', String(min));
  dial.setAttribute('aria-valuemax', String(max));
  const pointer = el('span', 'knob-pointer');
  dial.append(pointer);
  const caption = el('span', 'knob-label', options.label);
  const readout = el('span', 'knob-value');
  root.append(dial, caption, readout);

  let activeId: number | null = null;
  let last = { x: 0, y: 0 };

  const render = (): void => {
    const fraction = (value - min) / (max - min);
    dial.style.setProperty('--knob-angle', `${(-135 + fraction * 270).toFixed(2)}deg`);
    dial.setAttribute('aria-valuenow', value.toFixed(2));
    readout.textContent = options.format(value);
  };

  const apply = (next: number, commit: boolean): void => {
    value = clamp(next, min, max);
    render();
    options.onChange(value, commit);
  };

  const onDown = (event: PointerEvent): void => {
    if (activeId !== null) return;
    activeId = event.pointerId;
    dial.setPointerCapture(event.pointerId);
    last = { x: event.clientX, y: event.clientY };
  };

  const onMove = (event: PointerEvent): void => {
    if (event.pointerId !== activeId) return;
    const rect = dial.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const radius = Math.hypot(event.clientX - cx, event.clientY - cy);
    const dy = event.clientY - last.y;
    last = { x: event.clientX, y: event.clientY };
    apply(value + knobDelta(dy, radius, min, max), false);
  };

  const onUp = (event: PointerEvent): void => {
    if (event.pointerId !== activeId) return;
    activeId = null;
    options.onChange(value, true);
  };

  const onDouble = (): void => apply(defaultValue, true);

  const onKey = (event: KeyboardEvent): void => {
    const step = (max - min) / 100;
    if (event.key === 'ArrowUp' || event.key === 'ArrowRight') apply(value + step, true);
    else if (event.key === 'ArrowDown' || event.key === 'ArrowLeft') apply(value - step, true);
    else return;
    event.preventDefault();
  };

  dial.addEventListener('pointerdown', onDown);
  dial.addEventListener('pointermove', onMove);
  dial.addEventListener('pointerup', onUp);
  dial.addEventListener('pointercancel', onUp);
  dial.addEventListener('dblclick', onDouble);
  dial.addEventListener('keydown', onKey);
  render();

  return {
    element: root,
    setValue(next: number): void {
      if (activeId !== null) return;
      value = clamp(next, min, max);
      render();
    },
    dispose(): void {
      dial.removeEventListener('pointerdown', onDown);
      dial.removeEventListener('pointermove', onMove);
      dial.removeEventListener('pointerup', onUp);
      dial.removeEventListener('pointercancel', onUp);
      dial.removeEventListener('dblclick', onDouble);
      dial.removeEventListener('keydown', onKey);
    },
  };
}
