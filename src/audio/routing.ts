// Output-device classification and 3-tier preset binding resolution.
// Priority: per-song binding > specific output device > generic output category.
import { type PresetBinding } from '../eq/types';

export type OutputCategory = 'wired' | 'speaker' | 'bluetooth' | 'usb-dac' | 'chromecast' | 'other';

export const OUTPUT_CATEGORIES: readonly OutputCategory[] = [
  'wired',
  'speaker',
  'bluetooth',
  'usb-dac',
  'chromecast',
  'other',
];

export function classifyOutput(label: string): OutputCategory {
  const text = label.toLowerCase();
  if (/bluetooth|airpods|beats|buds|wireless headset/.test(text)) return 'bluetooth';
  if (/usb|dac/.test(text)) return 'usb-dac';
  if (/chromecast|cast/.test(text)) return 'chromecast';
  if (/headphone|headset|wired|jack|earphone|earpiece|line out/.test(text)) return 'wired';
  if (/speaker|built-in|internal/.test(text)) return 'speaker';
  return 'other';
}

// Device key for a sink. Falls back to the label when the platform exposes no sink id.
export function deviceKeyFor(sinkId: string, label: string): string {
  return sinkId !== '' ? sinkId : `label:${label}`;
}

// AudioContext.sinkId is Chromium-only. Other browsers return an empty string.
export function sinkIdOf(context: AudioContext): string {
  const withSink = context as AudioContext & { sinkId?: unknown };
  return typeof withSink.sinkId === 'string' ? withSink.sinkId : '';
}

export interface BindingContext {
  trackId: string;
  deviceKey: string;
  category: OutputCategory;
}

export function resolveBinding(bindings: readonly PresetBinding[], context: BindingContext): PresetBinding | undefined {
  const song = bindings.find((binding) => binding.scope === 'song' && binding.targetKey === context.trackId);
  if (song) return song;
  const device = bindings.find((binding) => binding.scope === 'device' && binding.targetKey === context.deviceKey);
  if (device) return device;
  return bindings.find((binding) => binding.scope === 'category' && binding.targetKey === context.category);
}
