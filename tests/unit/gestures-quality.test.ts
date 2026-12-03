import { describe, expect, it } from 'vitest';
import {
  classifyMiniGesture,
  classifyNowPlayingGesture,
  previousAction,
  scrubSpeedFor,
  scrubTarget,
} from '../../src/ui/gestures';
import { qualityBadge, qualityRows, signedDb, channelLabel } from '../../src/ui/player/quality';

describe('MiniPlayer gestures', () => {
  it('expands on a short quick tap', () => {
    expect(classifyMiniGesture(2, -3, 200)).toBe('expand');
  });

  it('does not expand on a slow or long-moving press', () => {
    expect(classifyMiniGesture(2, 2, 450)).toBe('none');
    expect(classifyMiniGesture(12, 0, 100)).toBe('none');
  });

  it('skips on horizontal swipes past 48 px and dominant in x', () => {
    expect(classifyMiniGesture(-60, 5, 200)).toBe('next');
    expect(classifyMiniGesture(60, -10, 200)).toBe('previous');
    expect(classifyMiniGesture(-50, 40, 200)).toBe('none');
    expect(classifyMiniGesture(-47, 0, 200)).toBe('none');
  });

  it('expands on an upward swipe past 40 px and dominant in y', () => {
    expect(classifyMiniGesture(5, -50, 200)).toBe('expand');
    expect(classifyMiniGesture(30, -45, 200)).toBe('none');
  });
});

describe('Now Playing collapse', () => {
  it('collapses on a downward drag past 60 px only at scroll top', () => {
    expect(classifyNowPlayingGesture(70, 0)).toBe('collapse');
    expect(classifyNowPlayingGesture(70, 12)).toBe('none');
    expect(classifyNowPlayingGesture(40, 0)).toBe('none');
  });
});

describe('scrubber', () => {
  it('steps the scrub speed down with distance', () => {
    expect(scrubSpeedFor(0)).toBe(1);
    expect(scrubSpeedFor(29)).toBe(1);
    expect(scrubSpeedFor(30)).toBe(0.5);
    expect(scrubSpeedFor(75)).toBe(0.25);
    expect(scrubSpeedFor(125)).toBe(0.1);
    expect(scrubSpeedFor(-40)).toBe(1);
  });

  it('maps a full-width drag to the full duration at 1.0x and clamps', () => {
    expect(scrubTarget(0, 300, 300, 200, 1)).toBeCloseTo(200, 6);
    expect(scrubTarget(100, 30, 300, 200, 0.1)).toBeCloseTo(100 + 20 * 0.1, 6);
    expect(scrubTarget(10, -900, 300, 200, 1)).toBe(0);
    expect(scrubTarget(190, 900, 300, 200, 1)).toBe(200);
  });
});

describe('Previous button', () => {
  it('goes to the previous track before 3 seconds', () => {
    expect(previousAction(1.5, Number.POSITIVE_INFINITY)).toBe('previous');
  });

  it('restarts the track at or after 3 seconds', () => {
    expect(previousAction(3, Number.POSITIVE_INFINITY)).toBe('restart');
    expect(previousAction(42, Number.POSITIVE_INFINITY)).toBe('restart');
  });

  it('goes to the previous track on a double tap regardless of position', () => {
    expect(previousAction(42, 180)).toBe('previous');
  });
});

describe('Quality Badge', () => {
  it('labels FLAC above 16-bit or 48 kHz as Hi-Res, other FLAC as Lossless, and the rest as Lossy', () => {
    expect(qualityBadge({ format: 'flac', sampleRate: 96000, bitDepth: 24 })).toBe('Hi-Res');
    expect(qualityBadge({ format: 'flac', sampleRate: 44100, bitDepth: 16 })).toBe('Lossless');
    expect(qualityBadge({ format: 'mp3', sampleRate: 44100, bitDepth: null })).toBe('Lossy');
  });

  it('builds the telemetry rows and formats Sound Check', () => {
    const rows = qualityRows(
      { format: 'flac', sampleRate: 44100, bitDepth: 16, channels: 2 },
      -2.04,
      'System default',
    );
    expect(rows).toEqual([
      { label: 'Codec', value: 'FLAC' },
      { label: 'Sample rate', value: '44.1 kHz' },
      { label: 'Bit depth', value: '16-bit' },
      { label: 'Channels', value: 'Stereo' },
      { label: 'Sound Check', value: '-2.0 dB' },
      { label: 'Output', value: 'System default' },
    ]);
    expect(signedDb(3.26)).toBe('+3.3 dB');
    expect(channelLabel(null)).toBe('—');
  });
});
