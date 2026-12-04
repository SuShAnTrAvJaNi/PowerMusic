// Human-readable labels for filter topologies and channel routing, shared by the cockpit and drawer.
import type { FilterType } from '../../dsp/biquad';
import type { ChannelRouting } from '../../dsp/bands';

export const FILTER_TYPE_LABELS: Record<FilterType, string> = {
  peaking: 'Peaking',
  lowshelf: 'Low Shelf',
  highshelf: 'High Shelf',
  lowpass: 'Low Pass',
  highpass: 'High Pass',
  bandpass: 'Band Pass',
};

export const ROUTING_LABELS: Record<ChannelRouting, string> = {
  stereo: 'L+R',
  left: 'L',
  right: 'R',
};
