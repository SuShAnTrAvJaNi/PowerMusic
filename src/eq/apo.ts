// Equalizer APO parametric EQ text format.
//
// Lines are "Preamp: X dB", "Channel: <positions>", and "Filter N: ON|OFF <type> ...". A Channel
// line selects the channels for the Filter lines that follow it, until the next Channel line.
// Accepted positions: ALL (case-insensitive), L, R, the numbers 1 (L) and 2 (R), and the other
// named positions (C, LFE, RL, RR, RC, SL, SR), which PowerMusic's stereo DSP cannot apply. Bands
// that target those are skipped with a warning.
//
// Parsing clamps every value to the DSP ranges and reports each clamp as a warning.
import { type FilterType } from '../dsp/biquad';
import {
  type BandSpec,
  type ChannelRouting,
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
const CHANNEL_PATTERN = /^\s*Channel\s*:\s*(.*)$/i;
const FILTER_PATTERN =
  /^\s*Filter\s*(\d+)?\s*:\s*(ON|OFF)\s+(PK|PEQ|LSC|LS|HSC|HS|LP|LPQ|HP|HPQ|BP)\b(.*)$/i;
const FC_PATTERN = /\bFc\s+([-+]?\d+(?:\.\d+)?)\s*Hz\b/i;
const GAIN_PATTERN = /\bGain\s+([-+]?\d+(?:\.\d+)?)\s*dB\b/i;
const Q_PATTERN = /\bQ\s+([-+]?\d+(?:\.\d+)?)\b/i;

const TYPE_FROM_APO: Record<string, FilterType> = {
  PK: 'peaking',
  PEQ: 'peaking',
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

// Selection of channel positions that the current Filter lines apply to.
interface ChannelSelection {
  left: boolean;
  right: boolean;
  unsupported: string[];
}

const ALL_CHANNELS: ChannelSelection = { left: true, right: true, unsupported: [] };

function parseChannelSelection(value: string, warnings: string[], lineNumber: number): ChannelSelection {
  const tokens = value.trim().split(/\s+/).filter((token) => token !== '');
  if (tokens.length === 0) {
    warnings.push(`Line ${lineNumber}: empty Channel line treated as ALL`);
    return ALL_CHANNELS;
  }
  const selection: ChannelSelection = { left: false, right: false, unsupported: [] };
  for (const token of tokens) {
    const upper = token.toUpperCase();
    if (upper === 'ALL') {
      selection.left = true;
      selection.right = true;
    } else if (upper === 'L' || upper === '1') {
      selection.left = true;
    } else if (upper === 'R' || upper === '2') {
      selection.right = true;
    } else {
      selection.unsupported.push(token);
    }
  }
  return selection;
}

function routingFor(selection: ChannelSelection): ChannelRouting | null {
  if (selection.unsupported.length > 0) return null;
  if (selection.left && selection.right) return 'stereo';
  if (selection.left) return 'left';
  if (selection.right) return 'right';
  return null;
}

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
  let selection: ChannelSelection = ALL_CHANNELS;
  const bands: BandSpec[] = [];

  const lines = text.split(/\r?\n/);
  lines.forEach((rawLine, index) => {
    const lineNumber = index + 1;
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#') || line.startsWith(';')) return;

    const preampMatch = PREAMP_PATTERN.exec(line);
    if (preampMatch) {
      if (sawPreamp) warnings.push(`Line ${lineNumber}: duplicate Preamp ignored`);
      sawPreamp = true;
      preampDb = clampWithWarning(Number(preampMatch[1]), PREAMP_RANGE_DB, 'Preamp', warnings);
      return;
    }

    const channelMatch = CHANNEL_PATTERN.exec(line);
    if (channelMatch) {
      selection = parseChannelSelection(channelMatch[1] ?? '', warnings, lineNumber);
      return;
    }

    const filterMatch = FILTER_PATTERN.exec(line);
    if (!filterMatch) {
      warnings.push(`Line ${lineNumber}: unrecognised entry skipped`);
      return;
    }

    const routing = routingFor(selection);
    if (routing === null) {
      warnings.push(
        `Line ${lineNumber}: filter targets unsupported channel(s) ${selection.unsupported.join(', ')} and was skipped`,
      );
      return;
    }

    if (bands.length >= MAX_BANDS) {
      warnings.push(`Line ${lineNumber}: more than ${MAX_BANDS} bands, extra filters skipped`);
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
      frequencyHz: clampWithWarning(frequencyHz, FREQUENCY_RANGE_HZ, `Line ${lineNumber} Fc`, warnings),
      gainDb: clampWithWarning(gainDb, BAND_GAIN_RANGE_DB, `Line ${lineNumber} Gain`, warnings),
      q: clampWithWarning(q, Q_RANGE, `Line ${lineNumber} Q`, warnings),
      routing,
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

function channelLineFor(routing: ChannelRouting): string {
  if (routing === 'left') return 'Channel: L';
  if (routing === 'right') return 'Channel: R';
  return 'Channel: ALL';
}

// Writes a Channel line whenever the routing of the next band differs from the last one written.
// The default selection is ALL, so a stereo band needs no line before it.
export function exportApo(input: { preampDb: number; bands: readonly BandSpec[] }): ApoExportResult {
  const warnings: string[] = [];
  const lines: string[] = [`Preamp: ${formatNumber(input.preampDb, 1)} dB`];
  let current: ChannelRouting = 'stereo';
  let number = 0;

  for (const band of input.bands) {
    if (band.routing !== current) {
      lines.push(channelLineFor(band.routing));
      current = band.routing;
    }
    number += 1;
    const state = band.enabled ? 'ON' : 'OFF';
    const apoType = APO_FROM_TYPE[band.type];
    const fc = `Fc ${formatNumber(band.frequencyHz, 1)} Hz`;
    const q = `Q ${formatNumber(band.q, 3)}`;
    const usesGain = band.type === 'peaking' || band.type === 'lowshelf' || band.type === 'highshelf';
    const gain = usesGain ? ` Gain ${formatNumber(band.gainDb, 2)} dB` : '';
    lines.push(`Filter ${number}: ${state} ${apoType} ${fc}${gain} ${q}`);
  }

  if (number > MAX_BANDS) warnings.push(`Exported ${number} bands; Equalizer APO accepts any count`);
  return { text: `${lines.join('\n')}\n`, warnings };
}
