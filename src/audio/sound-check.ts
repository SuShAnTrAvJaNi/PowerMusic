// Sound Check: context-aware -16 LUFS normalisation with a true-peak guard.
//
// Album gain is used for sequential album playback so quiet passages stay quiet. Track gain is
// used for shuffle and playlists so unrelated songs sit at a similar perceived loudness.
// Positive boosts are capped at min(targetGain, -1 - truePeak), which is the blueprint formula.
import { clamp } from '../dsp/bands';

export const TARGET_LUFS = -16;
export const REPLAYGAIN_REFERENCE_LUFS = -18;
export const SOUND_CHECK_LIMIT_DB = 24;
export const TRUE_PEAK_CEILING_DBFS = -1;

export type NormalisationContext = 'album' | 'track';

export interface SoundCheckInput {
  context: NormalisationContext;
  measuredLufs: number;
  truePeakDb: number;
  // A ReplayGain 2.0 tag refers to -18 LUFS, so the gain to -16 LUFS is replayGainDb + 2.
  replayGainDb?: number;
}

export function contextForPlayback(sequentialAlbum: boolean): NormalisationContext {
  return sequentialAlbum ? 'album' : 'track';
}

export function soundCheckGainDb(input: SoundCheckInput): number {
  let gainDb: number;
  if (Number.isFinite(input.measuredLufs)) {
    gainDb = TARGET_LUFS - input.measuredLufs;
  } else if (input.replayGainDb !== undefined && Number.isFinite(input.replayGainDb)) {
    gainDb = input.replayGainDb + (TARGET_LUFS - REPLAYGAIN_REFERENCE_LUFS);
  } else {
    return 0;
  }

  if (Number.isFinite(input.truePeakDb)) {
    gainDb = Math.min(gainDb, TRUE_PEAK_CEILING_DBFS - input.truePeakDb);
  }
  return clamp(gainDb, -SOUND_CHECK_LIMIT_DB, SOUND_CHECK_LIMIT_DB);
}
