import { type BandSpec } from '../dsp/bands';

export type PresetSource = 'apple' | 'custom' | 'apo' | 'autoeq';

export interface EqPreset {
  id: string;
  name: string;
  source: PresetSource;
  preampDb: number;
  bands: BandSpec[];
  createdAt: number;
  updatedAt: number;
}

export type BindingScope = 'song' | 'device' | 'category';

export interface PresetBinding {
  key: string;
  scope: BindingScope;
  targetKey: string;
  presetId: string;
}

export function bindingKey(scope: BindingScope, targetKey: string): string {
  return `${scope}:${targetKey}`;
}
