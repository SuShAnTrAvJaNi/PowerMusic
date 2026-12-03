// The 22 Apple Music EQ presets from the blueprint (section 3.2), expressed as 10-band graphic
// gains. The blueprint heading says 23 presets but its table lists 22; this file implements the
// 22 table rows. "Late Night" additionally engages the real-time compressor below.
import { type BandSpec, bandsFromLayout } from './bands';
import { type CompressorSettings } from '../worklets/state';

export const APPLE_EQ_FREQUENCIES_HZ = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const;

// Apple's 10-band layout uses constant-Q peaking filters at Q = sqrt(2) (one octave wide).
export const APPLE_EQ_Q = Math.SQRT2;

export interface ApplePreset {
  readonly id: string;
  readonly name: string;
  readonly gainsDb: readonly number[];
  readonly note: string;
  readonly compressor?: Partial<CompressorSettings> & { enabled: true };
}

export const LATE_NIGHT_COMPRESSOR: Partial<CompressorSettings> & { enabled: true } = {
  enabled: true,
  thresholdDb: -28,
  ratio: 3.5,
  attackMs: 8,
  releaseMs: 180,
  makeupDb: 6.5,
  crossoverHz: 20,
};

export const APPLE_PRESETS: readonly ApplePreset[] = [
  { id: 'flat', name: 'Flat', gainsDb: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], note: 'Unity bypass' },
  { id: 'acoustic', name: 'Acoustic', gainsDb: [4.5, 4.0, 3.0, 1.0, 1.5, 1.5, 3.0, 3.5, 3.0, 1.5], note: 'Warm body + string air' },
  { id: 'bass-booster', name: 'Bass Booster', gainsDb: [6.5, 5.5, 4.0, 2.0, 0, 0, 0, 0, 0, 0], note: 'Low-end shelf lift' },
  { id: 'bass-reducer', name: 'Bass Reducer', gainsDb: [-6.5, -5.5, -4.0, -2.0, 0, 0, 0, 0, 0, 0], note: 'Low-end attenuation' },
  { id: 'classical', name: 'Classical', gainsDb: [4.5, 3.5, 2.5, 1.5, -1.5, -1.5, 0, 2.0, 3.0, 3.5], note: 'Concert hall U-curve' },
  { id: 'dance', name: 'Dance', gainsDb: [5.5, 6.5, 4.5, 0, 1.5, 3.0, 4.0, 3.5, 3.0, 1.5], note: 'Punchy kick + synth bite' },
  { id: 'deep', name: 'Deep', gainsDb: [5.0, 4.0, 2.0, 1.0, 2.5, 2.0, 1.0, -1.5, -3.0, -4.0], note: 'Sub-heavy, rolled highs' },
  { id: 'electronic', name: 'Electronic', gainsDb: [5.0, 4.5, 1.5, 0, -2.0, 1.5, 1.0, 3.5, 4.5, 5.0], note: 'Sub-bass + crisp transients' },
  { id: 'hip-hop', name: 'Hip-Hop', gainsDb: [5.5, 5.0, 2.0, 2.5, -1.0, -1.0, 1.5, 0, 2.0, 3.0], note: 'Heavy sub + vocal clarity' },
  { id: 'jazz', name: 'Jazz', gainsDb: [3.5, 2.5, 1.0, 2.0, -1.5, -1.5, 0, 1.5, 3.0, 3.5], note: 'Upright bass + cymbal air' },
  {
    id: 'late-night',
    name: 'Late Night',
    gainsDb: [2.5, 2.0, 1.0, 0, 0, 0, 1.0, 1.5, 2.0, 2.0],
    note: 'Engages Real-Time DRC Compressor (Thresh -28 dB, Ratio 3.5:1, Attack 8 ms, Release 180 ms, Makeup +6.5 dB)',
    compressor: LATE_NIGHT_COMPRESSOR,
  },
  { id: 'latin', name: 'Latin', gainsDb: [4.5, 3.0, 0, 0, -1.5, -1.5, -1.5, 1.5, 3.5, 4.5], note: 'Percussion snap + warmth' },
  { id: 'lounge', name: 'Lounge', gainsDb: [-2.5, -1.5, 0, 1.5, 3.5, 2.5, 0, -1.5, 1.5, 1.0], note: 'Smooth midrange focus' },
  { id: 'piano', name: 'Piano', gainsDb: [2.5, 2.0, 0, 2.0, 2.5, 1.5, 3.0, 4.0, 2.5, 3.0], note: 'Hammer transient + harmonics' },
  { id: 'pop', name: 'Pop', gainsDb: [-1.5, -1.0, 0, 1.5, 3.5, 3.5, 1.5, 0, -1.0, -1.5], note: 'Vocal-forward arch' },
  { id: 'rnb', name: 'R&B', gainsDb: [3.0, 6.0, 4.5, 1.5, -2.0, -1.5, 2.0, 2.5, 2.0, 3.0], note: 'Deep 64 Hz groove + silky top' },
  { id: 'rock', name: 'Rock', gainsDb: [4.5, 3.5, 2.5, 1.0, -0.5, -1.0, 0.5, 2.5, 3.5, 4.0], note: 'Classic V-curve crunch' },
  { id: 'small-speakers', name: 'Small Speakers', gainsDb: [6.0, 5.0, 3.5, 2.0, 1.0, 0, -1.0, -1.5, -2.0, -2.5], note: 'Psychoacoustic bass lift' },
  { id: 'spoken-word', name: 'Spoken Word', gainsDb: [-3.5, -2.0, 0, 1.0, 3.5, 4.5, 4.5, 3.0, 1.0, -2.0], note: 'De-rumble + intelligibility' },
  { id: 'treble-booster', name: 'Treble Booster', gainsDb: [0, 0, 0, 0, 0, 1.0, 2.5, 4.0, 5.5, 6.5], note: 'High-frequency air lift' },
  { id: 'treble-reducer', name: 'Treble Reducer', gainsDb: [0, 0, 0, 0, 0, -1.0, -2.5, -4.0, -5.5, -6.5], note: 'Sibilance tamer' },
  { id: 'vocal-booster', name: 'Vocal Booster', gainsDb: [-1.5, -2.5, -2.5, 1.0, 3.5, 4.5, 4.0, 2.5, 0, -1.5], note: '500 Hz–4 kHz vocal presence' },
];

export function applePresetBands(preset: ApplePreset): BandSpec[] {
  return bandsFromLayout(APPLE_EQ_FREQUENCIES_HZ, preset.gainsDb, APPLE_EQ_Q);
}

export function applePresetById(id: string): ApplePreset | undefined {
  return APPLE_PRESETS.find((preset) => preset.id === id);
}
