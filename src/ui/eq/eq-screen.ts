// DSP cockpit: three swipeable decks over one shared chain state.
//   Deck 1 (EQ)       spline response, mode toggle, band add/remove, precise band sliders
//   Deck 2 (Tone)     Bass and Treble knobs with micro-sliders, Preamp, Balance, Smooth Tone Gains,
//                     Apple Sing vocal slider and Sound Enhancer
//   Deck 3 (Dynamics) compressor and the 0 dBFS limiter with LIMIT telemetry
// Every control writes through player.updateChain, so the worklet and the curve always agree.
import type { Player, PlayerSnapshot } from '../../audio/player';
import { bindPointer, type PointerGesture } from '../gestures';
import { el } from '../dom';
import {
  BAND_GAIN_RANGE_DB,
  DEFAULT_Q,
  FREQUENCY_RANGE_HZ,
  GRAPHIC_MAX_BANDS,
  GRAPHIC_MIN_BANDS,
  MAX_BANDS,
  Q_RANGE,
  type BandSpec,
} from '../../dsp/bands';
import type { FilterType } from '../../dsp/biquad';
import {
  BASS_RANGE,
  COMPRESSOR_CROSSOVER_RANGE_HZ,
  PREAMP_RANGE_DB,
  SHELF_Q_RANGE,
  TREBLE_RANGE,
  type ChainState,
} from '../../worklets/state';
import { FILTER_TYPE_LABELS, ROUTING_LABELS } from './labels';
import { mountKnob, type Knob } from './knob';
import { SplineEq } from './spline-eq';
import { resampleGraphic } from './curve-model';

export interface EqScreenOptions {
  player: Player;
  onOpenPresets(): void;
}

export interface EqScreen {
  element: HTMLElement;
  open(): void;
  close(): void;
  readonly isOpen: boolean;
  dispose(): void;
}

const DECK_NAMES = ['EQ', 'Tone', 'Dynamics'] as const;
const SWIPE_MIN_PX = 48;
const NEW_BAND_HZ = 1000;
const GRAPHIC_START_COUNT = 10;

// Log sliders keep frequency and Q perceptually even across their ranges.
function toLog(value: number): number {
  return Math.log10(value);
}

function fromLog(value: number): number {
  return 10 ** value;
}

function formatHz(hz: number): string {
  return hz >= 1000 ? `${(hz / 1000).toFixed(hz >= 10000 ? 1 : 2)} kHz` : `${Math.round(hz)} Hz`;
}

function formatDb(db: number): string {
  return `${db > 0 ? '+' : ''}${db.toFixed(1)} dB`;
}

interface Slider {
  element: HTMLLabelElement;
  input: HTMLInputElement;
  sync(value: number): void;
}

// A labelled range input with a live readout. `toInput` and `fromInput` map between the value
// domain and the slider domain, which is how log sliders work.
function slider(options: {
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  format(value: number): string;
  onInput(value: number, commit: boolean): void;
  testId?: string;
  toInput?: (value: number) => number;
  fromInput?: (value: number) => number;
}): Slider {
  const toInput = options.toInput ?? ((value: number) => value);
  const fromInput = options.fromInput ?? ((value: number) => value);
  const label = el('label', 'eq-slider');
  const caption = el('span', 'eq-slider-label', options.label);
  const input = el('input', 'eq-slider-input');
  input.type = 'range';
  input.min = String(toInput(options.min));
  input.max = String(toInput(options.max));
  input.step = String(options.step);
  input.value = String(toInput(options.value));
  input.setAttribute('aria-label', options.label);
  if (options.testId) input.setAttribute('data-testid', options.testId);
  const readout = el('span', 'eq-slider-value', options.format(options.value));
  label.append(caption, input, readout);

  input.addEventListener('input', () => {
    const value = fromInput(Number(input.value));
    readout.textContent = options.format(value);
    options.onInput(value, false);
  });
  input.addEventListener('change', () => {
    const value = fromInput(Number(input.value));
    options.onInput(value, true);
  });

  return {
    element: label,
    input,
    sync(value: number): void {
      if (document.activeElement === input) return;
      input.value = String(toInput(value));
      readout.textContent = options.format(value);
    },
  };
}

interface Toggle {
  element: HTMLButtonElement;
  sync(on: boolean): void;
}

function toggle(label: string, on: boolean, onChange: (next: boolean) => void, testId?: string): Toggle {
  const button = el('button', 'eq-toggle', label);
  button.type = 'button';
  button.setAttribute('aria-pressed', String(on));
  if (testId) button.setAttribute('data-testid', testId);
  button.addEventListener('click', () => {
    onChange(button.getAttribute('aria-pressed') !== 'true');
  });
  return {
    element: button,
    sync(value: boolean): void {
      button.setAttribute('aria-pressed', String(value));
    },
  };
}

export function mountEqScreen(root: HTMLElement, options: EqScreenOptions): EqScreen {
  const { player } = options;
  const element = el('section', 'eq-cockpit');
  element.setAttribute('data-testid', 'eq-cockpit');
  element.setAttribute('aria-label', 'DSP cockpit');
  element.hidden = true;

  let isOpen = false;
  let deckIndex = 0;
  let selected: number | null = null;
  const syncers: Array<(state: ChainState, snapshot: PlayerSnapshot) => void> = [];

  const update = (patch: Partial<ChainState>): void => {
    player.updateChain(patch);
  };
  const state = (): ChainState => player.snapshot().chain;

  // ---- Header and deck tabs -----------------------------------------------------------------
  const header = el('header', 'eq-header');
  const title = el('h2', 'eq-title', 'DSP cockpit');
  const closeButton = el('button', 'icon-button glass', 'Close');
  closeButton.type = 'button';
  closeButton.setAttribute('aria-label', 'Close DSP cockpit');
  const presetsButton = el('button', 'eq-toggle', 'Presets & AutoEQ');
  presetsButton.type = 'button';
  presetsButton.setAttribute('data-testid', 'open-presets');
  presetsButton.addEventListener('click', () => options.onOpenPresets());
  header.append(title, presetsButton, closeButton);

  const tabs = el('nav', 'eq-tabs');
  tabs.setAttribute('role', 'tablist');
  const tabButtons = DECK_NAMES.map((name, index) => {
    const button = el('button', 'eq-tab', name);
    button.type = 'button';
    button.setAttribute('role', 'tab');
    button.setAttribute('data-testid', `deck-tab-${index}`);
    button.addEventListener('click', () => showDeck(index));
    tabs.append(button);
    return button;
  });

  // ---- Deck 1: EQ --------------------------------------------------------------------------
  const eqToggle = toggle('EQ on', true, (next) => update({ eqEnabled: next }), 'eq-enabled');
  const parametricButton = el('button', 'eq-toggle', 'Parametric');
  parametricButton.type = 'button';
  parametricButton.setAttribute('data-testid', 'mode-parametric');
  const graphicButton = el('button', 'eq-toggle', 'Graphic');
  graphicButton.type = 'button';
  graphicButton.setAttribute('data-testid', 'mode-graphic');
  const modeGroup = el('div', 'eq-segmented');
  modeGroup.setAttribute('role', 'group');
  modeGroup.setAttribute('aria-label', 'EQ mode');
  modeGroup.append(parametricButton, graphicButton);

  const countSlider = slider({
    label: 'Graphic bands',
    min: GRAPHIC_MIN_BANDS,
    max: GRAPHIC_MAX_BANDS,
    step: 1,
    value: GRAPHIC_START_COUNT,
    format: (value) => `${Math.round(value)}`,
    testId: 'graphic-count',
    onInput: (value, commit) => {
      if (!commit) return;
      const current = state();
      update({ bands: resampleGraphic(current.bands, Math.round(value), current) });
    },
  });
  countSlider.element.hidden = true;

  const addButton = el('button', 'eq-toggle', 'Add band');
  addButton.type = 'button';
  addButton.setAttribute('data-testid', 'add-band');
  const removeButton = el('button', 'eq-toggle', 'Remove band');
  removeButton.type = 'button';
  removeButton.setAttribute('data-testid', 'remove-band');
  const flatButton = el('button', 'eq-toggle', 'Flat');
  flatButton.type = 'button';
  flatButton.setAttribute('data-testid', 'flat');
  const eqRow = el('div', 'eq-row');
  eqRow.append(eqToggle.element, modeGroup, countSlider.element, addButton, removeButton, flatButton);

  const splineHost = el('div', 'eq-spline-host');
  const spline = new SplineEq({
    getState: () => player.snapshot().chain,
    onBands: (bands) => update({ bands: capBands(bands) }),
    onSelect: (index) => {
      selected = index;
      refreshBandPanel();
    },
  });
  splineHost.append(spline.element);

  const bandTitle = el('p', 'eq-band-title', 'Select a node to edit it');
  bandTitle.setAttribute('data-testid', 'band-title');
  const bandType = el('select', 'eq-select');
  bandType.setAttribute('aria-label', 'Selected band filter type');
  for (const type of Object.keys(FILTER_TYPE_LABELS) as FilterType[]) {
    const option = el('option', undefined, FILTER_TYPE_LABELS[type]);
    option.value = type;
    bandType.append(option);
  }
  bandType.setAttribute('data-testid', 'band-type');
  const bandRouting = el('div', 'eq-segmented');
  bandRouting.setAttribute('role', 'group');
  bandRouting.setAttribute('aria-label', 'Channel routing');
  const routingButtons = (['stereo', 'left', 'right'] as const).map((routing) => {
    const button = el('button', 'eq-toggle', ROUTING_LABELS[routing]);
    button.type = 'button';
    button.dataset.routing = routing;
    button.setAttribute('data-testid', `route-${routing}`);
    button.addEventListener('click', () => editSelected((band) => ({ ...band, routing })));
    bandRouting.append(button);
    return button;
  });

  const bandFrequency = slider({
    label: 'Frequency',
    min: FREQUENCY_RANGE_HZ.min,
    max: FREQUENCY_RANGE_HZ.max,
    step: 0.001,
    value: NEW_BAND_HZ,
    format: formatHz,
    testId: 'band-frequency',
    toInput: toLog,
    fromInput: fromLog,
    onInput: (value, commit) => editSelected((band) => ({ ...band, frequencyHz: value }), commit),
  });
  const bandGain = slider({
    label: 'Gain',
    min: BAND_GAIN_RANGE_DB.min,
    max: BAND_GAIN_RANGE_DB.max,
    step: 0.1,
    value: 0,
    format: formatDb,
    testId: 'band-gain',
    onInput: (value, commit) => editSelected((band) => ({ ...band, gainDb: value }), commit),
  });
  const bandQ = slider({
    label: 'Q',
    min: Q_RANGE.min,
    max: Q_RANGE.max,
    step: 0.001,
    value: DEFAULT_Q,
    format: (value) => value.toFixed(2),
    testId: 'band-q',
    toInput: toLog,
    fromInput: fromLog,
    onInput: (value, commit) => editSelected((band) => ({ ...band, q: value }), commit),
  });
  bandType.addEventListener('change', () => editSelected((band) => ({ ...band, type: bandType.value as FilterType })));

  const bandPanel = el('div', 'eq-band-panel');
  bandPanel.append(bandTitle, bandType, bandRouting, bandFrequency.element, bandGain.element, bandQ.element);

  const deck1 = el('section', 'eq-deck');
  deck1.setAttribute('data-testid', 'deck-0');
  deck1.append(eqRow, splineHost, bandPanel);

  // ---- Deck 2: Tone and mix ------------------------------------------------------------------
  const bassKnob: Knob = mountKnob({
    label: 'Bass',
    min: BASS_RANGE.gain.min,
    max: BASS_RANGE.gain.max,
    value: 0,
    defaultValue: 0,
    format: formatDb,
    testId: 'knob-bass',
    onChange: (value) => setShelfGain('bass', value),
  });
  const trebleKnob: Knob = mountKnob({
    label: 'Treble',
    min: TREBLE_RANGE.gain.min,
    max: TREBLE_RANGE.gain.max,
    value: 0,
    defaultValue: 0,
    format: formatDb,
    testId: 'knob-treble',
    onChange: (value) => setShelfGain('treble', value),
  });

  const bassCorner = slider({
    label: 'Bass corner',
    min: BASS_RANGE.frequency.min,
    max: BASS_RANGE.frequency.max,
    step: 0.1,
    value: 90,
    format: formatHz,
    testId: 'bass-corner',
    onInput: (value) => setShelf('bass', { frequencyHz: value }),
  });
  const trebleCorner = slider({
    label: 'Treble corner',
    min: TREBLE_RANGE.frequency.min,
    max: TREBLE_RANGE.frequency.max,
    step: 1,
    value: 10000,
    format: formatHz,
    testId: 'treble-corner',
    onInput: (value) => setShelf('treble', { frequencyHz: value }),
  });
  const bassQ = slider({
    label: 'Bass shelf Q',
    min: SHELF_Q_RANGE.min,
    max: SHELF_Q_RANGE.max,
    step: 0.01,
    value: 0.71,
    format: (value) => value.toFixed(2),
    testId: 'bass-q',
    onInput: (value) => setShelf('bass', { q: value }),
  });
  const trebleQ = slider({
    label: 'Treble shelf Q',
    min: SHELF_Q_RANGE.min,
    max: SHELF_Q_RANGE.max,
    step: 0.01,
    value: 0.71,
    format: (value) => value.toFixed(2),
    testId: 'treble-q',
    onInput: (value) => setShelf('treble', { q: value }),
  });

  const bassColumn = el('div', 'eq-knob-column');
  bassColumn.append(bassKnob.element, bassCorner.element, bassQ.element);
  const trebleColumn = el('div', 'eq-knob-column');
  trebleColumn.append(trebleKnob.element, trebleCorner.element, trebleQ.element);
  const knobRow = el('div', 'eq-knob-row');
  knobRow.append(bassColumn, trebleColumn);

  const smoothToggle = toggle('Smooth Tone Gains', true, (next) => update({ tone: { ...state().tone, smoothGains: next } }), 'smooth-tone');
  const preamp = slider({
    label: 'Preamp',
    min: PREAMP_RANGE_DB.min,
    max: PREAMP_RANGE_DB.max,
    step: 0.1,
    value: 0,
    format: formatDb,
    testId: 'preamp',
    onInput: (value) => update({ preampDb: value }),
  });
  const balance = slider({
    label: 'Balance',
    min: -1,
    max: 1,
    step: 0.01,
    value: 0,
    format: (value) => (Math.abs(value) < 0.005 ? 'Centre' : value < 0 ? `L ${Math.round(-value * 100)}%` : `R ${Math.round(value * 100)}%`),
    testId: 'balance',
    onInput: (value) => update({ balance: value }),
  });
  const sing = slider({
    label: 'Apple Sing vocal',
    min: 0,
    max: 100,
    step: 1,
    value: 0,
    format: (value) => `${Math.round(value)}%`,
    testId: 'sing-amount',
    onInput: (value) => update({ sing: { ...state().sing, amount: value / 100 } }),
  });
  const singMode = el('select', 'eq-select');
  singMode.setAttribute('aria-label', 'Sing method');
  singMode.setAttribute('data-testid', 'sing-mode');
  for (const [value, text] of [
    ['spectral', 'Centre-channel spectral'],
    ['stem', 'Stem subtraction'],
  ] as const) {
    const option = el('option', undefined, text);
    option.value = value;
    singMode.append(option);
  }
  singMode.addEventListener('change', () =>
    update({ sing: { ...state().sing, mode: singMode.value === 'stem' ? 'stem' : 'spectral' } }),
  );
  const enhancer = toggle('Sound Enhancer', false, (next) => update({ enhancer: { enabled: next } }), 'sound-enhancer');

  const deck2 = el('section', 'eq-deck');
  deck2.setAttribute('data-testid', 'deck-1');
  const mixColumn = el('div', 'eq-mix');
  mixColumn.append(smoothToggle.element, preamp.element, balance.element, sing.element, singMode, enhancer.element);
  deck2.append(knobRow, mixColumn);

  // ---- Deck 3: Dynamics ----------------------------------------------------------------------
  const compToggle = toggle('Compressor', false, (next) => update({ compressor: { ...state().compressor, enabled: next } }), 'compressor-enabled');
  const compThreshold = slider({
    label: 'Threshold',
    min: -60,
    max: 0,
    step: 0.1,
    value: -20,
    format: formatDb,
    testId: 'comp-threshold',
    onInput: (value) => update({ compressor: { ...state().compressor, thresholdDb: value } }),
  });
  const compRatio = slider({
    label: 'Ratio',
    min: 1,
    max: 20,
    step: 0.1,
    value: 2,
    format: (value) => `${value.toFixed(1)}:1`,
    testId: 'comp-ratio',
    onInput: (value) => update({ compressor: { ...state().compressor, ratio: value } }),
  });
  const compAttack = slider({
    label: 'Attack',
    min: 0.1,
    max: 500,
    step: 0.1,
    value: 10,
    format: (value) => `${value.toFixed(1)} ms`,
    testId: 'comp-attack',
    onInput: (value) => update({ compressor: { ...state().compressor, attackMs: value } }),
  });
  const compRelease = slider({
    label: 'Release',
    min: 1,
    max: 3000,
    step: 1,
    value: 120,
    format: (value) => `${Math.round(value)} ms`,
    testId: 'comp-release',
    onInput: (value) => update({ compressor: { ...state().compressor, releaseMs: value } }),
  });
  const compMakeup = slider({
    label: 'Makeup',
    min: 0,
    max: 24,
    step: 0.1,
    value: 0,
    format: formatDb,
    testId: 'comp-makeup',
    onInput: (value) => update({ compressor: { ...state().compressor, makeupDb: value } }),
  });
  const compCrossover = slider({
    label: 'Sidechain crossover',
    min: COMPRESSOR_CROSSOVER_RANGE_HZ.min,
    max: COMPRESSOR_CROSSOVER_RANGE_HZ.max,
    step: 0.1,
    value: 20,
    format: formatHz,
    testId: 'comp-crossover',
    toInput: toLog,
    fromInput: fromLog,
    onInput: (value) => update({ compressor: { ...state().compressor, crossoverHz: value } }),
  });

  const limiterToggle = toggle('0 dBFS Limiter', true, (next) => update({ limiter: { ...state().limiter, enabled: next } }), 'limiter-enabled');
  const limiterCeiling = slider({
    label: 'Ceiling',
    min: -12,
    max: 0,
    step: 0.1,
    value: 0,
    format: formatDb,
    testId: 'limiter-ceiling',
    onInput: (value) => update({ limiter: { ...state().limiter, ceilingDb: value } }),
  });
  const limiterRelease = slider({
    label: 'Limiter release',
    min: 1,
    max: 1000,
    step: 1,
    value: 60,
    format: (value) => `${Math.round(value)} ms`,
    testId: 'limiter-release',
    onInput: (value) => update({ limiter: { ...state().limiter, releaseMs: value } }),
  });
  const limitReadout = el('p', 'eq-limit-readout', 'Gain reduction 0.0 dB');
  limitReadout.setAttribute('data-testid', 'limit-readout');

  const deck3 = el('section', 'eq-deck');
  deck3.setAttribute('data-testid', 'deck-2');
  deck3.append(
    compToggle.element,
    compThreshold.element,
    compRatio.element,
    compAttack.element,
    compRelease.element,
    compMakeup.element,
    compCrossover.element,
    limiterToggle.element,
    limiterCeiling.element,
    limiterRelease.element,
    limitReadout,
  );

  // ---- Deck pager ----------------------------------------------------------------------------
  const track = el('div', 'eq-deck-track');
  track.append(deck1, deck2, deck3);
  const pager = el('div', 'eq-pager');
  pager.append(track);

  function showDeck(index: number): void {
    deckIndex = Math.min(DECK_NAMES.length - 1, Math.max(0, index));
    track.style.transform = `translateX(${-deckIndex * 100}%)`;
    tabButtons.forEach((button, i) => {
      button.setAttribute('aria-selected', String(i === deckIndex));
      button.tabIndex = i === deckIndex ? 0 : -1;
    });
  }

  // Swipe between decks. Controls, the spline canvas and knobs keep their own pointer gestures.
  const unbindPager = bindPointer(pager, {
    accept: (event) =>
      !(event.target instanceof Element) ||
      event.target.closest('canvas, button, input, select, .knob-dial, .eq-menu') === null,
    onEnd: (gesture: PointerGesture) => {
      if (Math.abs(gesture.dx) < SWIPE_MIN_PX || Math.abs(gesture.dx) <= 2 * Math.abs(gesture.dy)) return;
      showDeck(gesture.dx < 0 ? deckIndex + 1 : deckIndex - 1);
    },
  });

  // ---- Band editing --------------------------------------------------------------------------
  function capBands(bands: BandSpec[]): BandSpec[] {
    return bands.slice(0, MAX_BANDS);
  }

  function editSelected(change: (band: BandSpec) => BandSpec, commit = true): void {
    if (selected === null) return;
    const current = state();
    const band = current.bands[selected];
    if (!band) return;
    const bands = current.bands.map((item, index) => (index === selected ? change(item) : item));
    update({ bands });
    if (commit) refreshBandPanel();
  }

  function refreshBandPanel(): void {
    const current = state();
    const band = selected === null ? undefined : current.bands[selected];
    const graphic = current.eqMode === 'graphic';
    bandPanel.toggleAttribute('data-disabled', band === undefined);
    if (!band || selected === null) {
      bandTitle.textContent = 'Select a node to edit it';
      return;
    }
    bandTitle.textContent = `Band ${selected + 1} · ${FILTER_TYPE_LABELS[band.type]} · ${formatHz(band.frequencyHz)} · ${formatDb(band.gainDb)}`;
    bandType.value = band.type;
    bandType.disabled = graphic;
    bandFrequency.element.hidden = graphic;
    bandQ.element.hidden = graphic;
    routingButtons.forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.routing === band.routing)));
    bandFrequency.sync(band.frequencyHz);
    bandGain.sync(band.gainDb);
    bandQ.sync(band.q);
  }

  // ---- Actions -------------------------------------------------------------------------------
  function setShelfGain(which: 'bass' | 'treble', gainDb: number): void {
    setShelf(which, { gainDb });
  }

  function setShelf(which: 'bass' | 'treble', patch: Partial<{ gainDb: number; frequencyHz: number; q: number }>): void {
    const current = state();
    update({ tone: { ...current.tone, [which]: { ...current.tone[which], ...patch } } });
  }

  parametricButton.addEventListener('click', () => update({ eqMode: 'parametric' }));
  graphicButton.addEventListener('click', () => {
    const current = state();
    if (current.eqMode === 'graphic') return;
    update({ eqMode: 'graphic', bands: resampleGraphic(current.bands, Math.round(Number(countSlider.input.value)), current) });
  });
  addButton.addEventListener('click', () => {
    const current = state();
    if (current.eqMode === 'graphic' || current.bands.length >= MAX_BANDS) return;
    const band: BandSpec = { enabled: true, type: 'peaking', frequencyHz: NEW_BAND_HZ, gainDb: 0, q: DEFAULT_Q, routing: 'stereo' };
    selected = current.bands.length;
    update({ bands: [...current.bands, band] });
    refreshBandPanel();
  });
  removeButton.addEventListener('click', () => {
    const current = state();
    if (selected === null || current.eqMode === 'graphic') return;
    update({ bands: current.bands.filter((_, index) => index !== selected) });
    selected = null;
    refreshBandPanel();
  });
  flatButton.addEventListener('click', () => {
    const current = state();
    update({ bands: current.eqMode === 'graphic' ? current.bands.map((band) => ({ ...band, gainDb: 0 })) : [] });
    selected = null;
    refreshBandPanel();
  });

  // ---- Sync ----------------------------------------------------------------------------------
  syncers.push((chain, snapshot) => {
    eqToggle.sync(chain.eqEnabled);
    parametricButton.setAttribute('aria-pressed', String(chain.eqMode === 'parametric'));
    graphicButton.setAttribute('aria-pressed', String(chain.eqMode === 'graphic'));
    countSlider.element.hidden = chain.eqMode !== 'graphic';
    addButton.disabled = chain.eqMode === 'graphic' || chain.bands.length >= MAX_BANDS;
    removeButton.disabled = chain.eqMode === 'graphic' || selected === null;
    if (selected !== null && selected >= chain.bands.length) selected = null;
    if (selected !== null) refreshBandPanel();
    else bandPanel.toggleAttribute('data-disabled', true);

    bassKnob.setValue(chain.tone.bass.gainDb);
    trebleKnob.setValue(chain.tone.treble.gainDb);
    bassCorner.sync(chain.tone.bass.frequencyHz);
    trebleCorner.sync(chain.tone.treble.frequencyHz);
    bassQ.sync(chain.tone.bass.q);
    trebleQ.sync(chain.tone.treble.q);
    smoothToggle.sync(chain.tone.smoothGains);
    preamp.sync(chain.preampDb);
    balance.sync(chain.balance);
    sing.sync(chain.sing.amount * 100);
    singMode.value = chain.sing.mode;
    enhancer.sync(chain.enhancer.enabled);

    compToggle.sync(chain.compressor.enabled);
    compThreshold.sync(chain.compressor.thresholdDb);
    compRatio.sync(chain.compressor.ratio);
    compAttack.sync(chain.compressor.attackMs);
    compRelease.sync(chain.compressor.releaseMs);
    compMakeup.sync(chain.compressor.makeupDb);
    compCrossover.sync(chain.compressor.crossoverHz);
    limiterToggle.sync(chain.limiter.enabled);
    limiterCeiling.sync(chain.limiter.ceilingDb);
    limiterRelease.sync(chain.limiter.releaseMs);
    limitReadout.textContent = `Gain reduction ${snapshot.limiter.grDb.toFixed(1)} dB${snapshot.limiter.hold ? ' · LIMIT' : ''}`;
  });

  // Keep all controls in sync with the shared state without interrupting an active drag.
  const unsubscribe = player.subscribe(() => {
    const snapshot = player.snapshot();
    for (const sync of syncers) sync(snapshot.chain, snapshot);
  });

  // ---- Shell ---------------------------------------------------------------------------------
  const onClose = (): void => close();
  closeButton.addEventListener('click', onClose);
  const onKey = (event: KeyboardEvent): void => {
    if (isOpen && event.key === 'Escape') close();
  };
  document.addEventListener('keydown', onKey);

  element.append(header, tabs, pager);
  root.append(element);
  showDeck(0);
  const initial = player.snapshot();
  for (const sync of syncers) sync(initial.chain, initial);

  function open(): void {
    isOpen = true;
    element.hidden = false;
    element.classList.add('is-open');
    const snapshot = player.snapshot();
    for (const sync of syncers) sync(snapshot.chain, snapshot);
  }

  function close(): void {
    isOpen = false;
    element.hidden = true;
    element.classList.remove('is-open');
    spline.select(null);
    selected = null;
  }

  return {
    element,
    open,
    close,
    get isOpen() {
      return isOpen;
    },
    dispose(): void {
      unsubscribe();
      unbindPager();
      document.removeEventListener('keydown', onKey);
      closeButton.removeEventListener('click', onClose);
      bassKnob.dispose();
      trebleKnob.dispose();
      spline.dispose();
      element.remove();
    },
  };
}
