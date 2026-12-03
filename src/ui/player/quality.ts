// Quality Badge: a short label for the track and the rows shown in its telemetry popover.
import type { TrackRecord } from '../../metadata/types';

export type QualityBadge = 'Lossless' | 'Hi-Res' | 'Lossy';

export function qualityBadge(track: Pick<TrackRecord, 'format' | 'sampleRate' | 'bitDepth'>): QualityBadge {
  if (track.format !== 'flac') return 'Lossy';
  const hiRes = (track.sampleRate ?? 0) > 48000 || (track.bitDepth ?? 0) > 16;
  return hiRes ? 'Hi-Res' : 'Lossless';
}

export function channelLabel(channels: number | null): string {
  if (channels === null) return '—';
  if (channels === 1) return 'Mono';
  if (channels === 2) return 'Stereo';
  return `${channels} channels`;
}

export function sampleRateLabel(sampleRate: number | null): string {
  if (sampleRate === null) return '—';
  return `${(sampleRate / 1000).toFixed(1)} kHz`;
}

export function signedDb(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  const sign = rounded > 0 ? '+' : '';
  return `${sign}${rounded.toFixed(1)} dB`;
}

export interface QualityRow {
  label: string;
  value: string;
}

export function qualityRows(
  track: Pick<TrackRecord, 'format' | 'sampleRate' | 'bitDepth' | 'channels'>,
  soundCheckDb: number,
  outputLabel: string,
): QualityRow[] {
  return [
    { label: 'Codec', value: track.format.toUpperCase() },
    { label: 'Sample rate', value: sampleRateLabel(track.sampleRate) },
    { label: 'Bit depth', value: track.bitDepth === null ? '—' : `${track.bitDepth}-bit` },
    { label: 'Channels', value: channelLabel(track.channels) },
    { label: 'Sound Check', value: signedDb(soundCheckDb) },
    { label: 'Output', value: outputLabel },
  ];
}
