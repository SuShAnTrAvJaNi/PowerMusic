// Equalizer APO parametric EQ text format (GraphicEQ-free subset): one "Preamp" line and one
// "Filter N: ON|OFF <type> ..." line per band. Parsing clamps every value to the DSP ranges and
// reports each clamp as a warning instead of failing the whole import.
import { type FilterType } from '../dsp/biquad';
import {
  type BandSpec,
  BAND_GAIN_RANGE_DB,
  DEFAULT_Q,
  FREQUENCY_RANGE_HZ,
  MAX_BANDS,
  Q_RANGE,
  sanitizeBand,
} from '../dsp/bands';
import { PREAMP_RANGE_DB } from '../worklets/state';

export interface ApoParseResult {
  preampDb: number;
  bands: BandSpec[];
  warnings: string[];
}

export interface ApoExportResult {
  text: string;
  warnings: string[];
}

const PREAMP_PATTERN = /^\s*Preamp\s*:\s*([-+]?\d+(?:\.\d+)?)\s*dB\s*$/i;
const FILTER_PATTERN =
  /^\s*Filter\s*(\d+)?\s*:\s*(ON|OFF)\s+(PK|LSC|LS|HSC|HS|LP|LPQ|HP|HPQ|BP)\b(.*)$/i;
const FC_PATTERN = /\bFc\s+([-+]?\d+(?:\.\d+)?)\s*Hz\b/i;
const GAIN_PATTERN = /\bGain\s+([-+]?\d+(?:\.\d+)?)\s*dB\b/i;
const Q_PATTERN = /\bQ\s+([-+]?\d+(?:\.\d+)?)\b/i;

const TYPE_FROM_APO: Record<string, FilterType> = {
  PK: 'peaking',
  LSC: 'lowshelf',
  LS: 'lowshelf',
  HSC: 'highshelf',
  HS: 'highshelf',
  LP: 'lowpass',
  LPQ: 'lowpass',
  HP: 'highpass',
  HPQ: 'highpass',
  BP: 'bandpass',
};

const APO_FROM_TYPE: Record<FilterType, string> = {
  peaking: 'PK',
  lowshelf: 'LSC',
  highshelf: 'HSC',
  lowpass: 'LP',
  highpass: 'HP',
  bandpass: 'BP',
};

function clampWithWarning(
  value: number,
  range: { min: number; max: number },
  label: string,
  warnings: string[],
): number {
  const clamped = Math.min(range.max, Math.max(range.min, value));
  if (clamped !== value) {
    warnings.push(`${label} ${value} clamped to ${clamped}`);
  }
  return clamped;
}

export function parseApo(text: string): ApoParseResult {
  const warnings: string[] = [];
  let preampDb = 0;
  let sawPreamp = false;
  const bands: BandSpec[] = [];

  const lines = text.split(/\r?\n/);
  lines.forEach((rawLine, index) => {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#') || line.startsWith(';')) return;

    const preampMatch = PREAMP_PATTERN.exec(line);
    if (preampMatch) {
      if (sawPreamp) warnings.push(`Line ${index + 1}: duplicate Preamp ignored`);
      sawPreamp = true;
      preampDb = clampWithWarning(Number(preampMatch[1]), PREAMP_RANGE_DB, 'Preamp', warnings);
      return;
    }

    const filterMatch = FILTER_PATTERN.exec(line);
    if (!filterMatch) {
      warnings.push(`Line ${index + 1}: unrecognised entry skipped`);
      return;
    }

    if (bands.length >= MAX_BANDS) {
      warnings.push(`Line ${index + 1}: more than ${MAX_BANDS} bands, extra filters skipped`);
      return;
    }

    const [, , state, typeToken, rest = ''] = filterMatch;
    const type = TYPE_FROM_APO[(typeToken ?? '').toUpperCase()] ?? 'peaking';
    const fcMatch = FC_PATTERN.exec(rest);
    const gainMatch = GAIN_PATTERN.exec(rest);
    const qMatch = Q_PATTERN.exec(rest);

    const frequencyHz = fcMatch ? Number(fcMatch[1]) : 1000;
    const gainDb = gainMatch ? Number(gainMatch[1]) : 0;
    const q = qMatch ? Number(qMatch[1]) : DEFAULT_Q;

    const band = sanitizeBand({
      enabled: (state ?? '').toUpperCase() === 'ON',
      type,
      frequencyHz: clampWithWarning(frequencyHz, FREQUENCY_RANGE_HZ, `Line ${index + 1} Fc`, warnings),
      gainDb: clampWithWarning(gainDb, BAND_GAIN_RANGE_DB, `Line ${index + 1} Gain`, warnings),
      q: clampWithWarning(q, Q_RANGE, `Line ${index + 1} Q`, warnings),
      routing: 'stereo',
    });
    bands.push(band);
  });

  if (bands.length === 0 && !sawPreamp) {
    warnings.push('No Preamp or Filter lines found');
  }
  return { preampDb, bands, warnings };
}

function formatNumber(value: number, digits: number): string {
  return Number(value.toFixed(digits)).toString();
}

export function exportApo(input: { preampDb: number; bands: readonly BandSpec[] }): ApoExportResult {
  const warnings: string[] = [];
  const lines: string[] = [`Preamp: ${formatNumber(input.preampDb, 1)} dB`];
  let number = 0;

  input.bands.forEach((band, index) => {
    if (band.routing !== 'stereo') {
      warnings.push(`Band ${index + 1} (${band.routing}-only) skipped: per-channel APO syntax is not exported`);
      return;
    }
    number += 1;
    const state = band.enabled ? 'ON' : 'OFF';
    const apoType = APO_FROM_TYPE[band.type];
    const fc = `Fc ${formatNumber(band.frequencyHz, 1)} Hz`;
    const q = `Q ${formatNumber(band.q, 3)}`;
    const usesGain = band.type === 'peaking' || band.type === 'lowshelf' || band.type === 'highshelf';
    const gain = usesGain ? ` Gain ${formatNumber(band.gainDb, 2)} dB` : '';
    lines.push(`Filter ${number}: ${state} ${apoType} ${fc}${gain} ${q}`);
  });

  return { text: `${lines.join('\n')}\n`, warnings };
}
