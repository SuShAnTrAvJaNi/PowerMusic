// Spectrum and oscilloscope helpers. The bin mapping and bar/point builders are pure, so they can be
// tested in Node. Drawing takes a 2D context and only paints.

export const SPECTRUM_MIN_HZ = 30;
export const SPECTRUM_MAX_HZ = 16000;

export interface BinRange {
  start: number;
  end: number; // exclusive
}

// Log-spaced groups of FFT bins. Each bar averages one range, so low and high frequencies get
// comparable visual width.
export function spectrumBinRanges(
  binCount: number,
  sampleRate: number,
  barCount: number,
  minHz = SPECTRUM_MIN_HZ,
  maxHz = SPECTRUM_MAX_HZ,
): BinRange[] {
  if (binCount <= 0 || barCount <= 0 || sampleRate <= 0) return [];
  const hzPerBin = sampleRate / (2 * binCount);
  const ratio = maxHz / minHz;
  const ranges: BinRange[] = [];
  let previousEnd = 0;
  for (let bar = 0; bar < barCount; bar++) {
    const edgeHz = minHz * ratio ** ((bar + 1) / barCount);
    const end = Math.min(binCount, Math.max(previousEnd + 1, Math.round(edgeHz / hzPerBin)));
    ranges.push({ start: Math.min(previousEnd, binCount - 1), end: Math.min(binCount, end) });
    previousEnd = Math.min(binCount, end);
  }
  return ranges;
}

// Converts 0–255 frequency bytes into 0–1 bar heights by averaging each range.
export function barsFromBytes(data: Uint8Array, ranges: readonly BinRange[]): Float32Array {
  const bars = new Float32Array(ranges.length);
  ranges.forEach((range, index) => {
    let sum = 0;
    let count = 0;
    for (let bin = range.start; bin < range.end && bin < data.length; bin++) {
      sum += data[bin] ?? 0;
      count++;
    }
    bars[index] = count > 0 ? sum / count / 255 : 0;
  });
  return bars;
}

// Maps time-domain samples (-1..1) onto a horizontal canvas as y positions in 0..1.
export function scopePoints(samples: Float32Array, width: number): Float32Array {
  const points = new Float32Array(samples.length * 2);
  const step = samples.length > 1 ? width / (samples.length - 1) : 0;
  for (let i = 0; i < samples.length; i++) {
    points[i * 2] = i * step;
    points[i * 2 + 1] = 0.5 - (samples[i] ?? 0) * 0.5;
  }
  return points;
}

// Peak caps rise instantly with each bar and then fall at a fixed rate in normalised height per
// second, so the fall speed is the same at any frame rate.
export const PEAK_FALL_PER_SEC = 0.9;
export const PEAK_CAP_PX = 2;

// Returns the cap array for the next frame. Reuses the array when the bar count is unchanged.
export function updatePeakCaps(
  caps: Float32Array<ArrayBuffer>,
  bars: Float32Array,
  dtSec: number,
  fallPerSec: number = PEAK_FALL_PER_SEC,
): Float32Array<ArrayBuffer> {
  const next: Float32Array<ArrayBuffer> = caps.length === bars.length ? caps : new Float32Array(bars.length);
  const fall = Math.max(0, fallPerSec) * Math.max(0, dtSec);
  for (let i = 0; i < bars.length; i++) {
    const level = Math.min(1, Math.max(0, bars[i] ?? 0));
    const previous = next[i] ?? 0;
    next[i] = level >= previous ? level : Math.max(level, previous - fall);
  }
  return next;
}

export function drawBars(
  ctx: CanvasRenderingContext2D,
  bars: Float32Array,
  width: number,
  height: number,
  color: string,
  peaks?: Float32Array,
): void {
  if (bars.length === 0) return;
  const gap = 2;
  const barWidth = Math.max(1, width / bars.length - gap);
  ctx.fillStyle = color;
  for (let i = 0; i < bars.length; i++) {
    const level = Math.min(1, Math.max(0, bars[i] ?? 0));
    const barHeight = level * height;
    const x = i * (barWidth + gap);
    ctx.fillRect(x, height - barHeight, barWidth, barHeight);
    if (peaks) {
      const peak = Math.min(1, Math.max(0, peaks[i] ?? 0));
      ctx.fillRect(x, height - peak * height - PEAK_CAP_PX, barWidth, PEAK_CAP_PX);
    }
  }
}

export function drawScope(
  ctx: CanvasRenderingContext2D,
  points: Float32Array,
  height: number,
  color: string,
): void {
  if (points.length < 4) return;
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(points[0] ?? 0, (points[1] ?? 0.5) * height);
  for (let i = 2; i < points.length; i += 2) {
    ctx.lineTo(points[i] ?? 0, (points[i + 1] ?? 0.5) * height);
  }
  ctx.stroke();
}
