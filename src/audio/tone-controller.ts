// Smooth Tone Gains controller. The DSP worklet owns the actual shelf gains; this controller
// keeps the main-thread volume and tone state in step and exposes the effective tone gain for
// the UI readout. Volume updates are coalesced to one per animation frame.
import { type ChainState } from '../worklets/state';
import { type DspNode } from '../worklets/dsp-node';
import { effectiveToneGainDb, smoothToneScale } from '../dsp/tone';

export class ToneController {
  private readonly node: DspNode;
  private state: ChainState;
  private pendingVolume: number | null = null;
  private frame: number | null = null;

  constructor(node: DspNode, initial: ChainState) {
    this.node = node;
    this.state = initial;
  }

  setState(next: ChainState): void {
    this.state = next;
    this.node.setState(next);
  }

  // Coalesces rapid volume changes into a single worklet message per frame.
  setVolume(volume: number): void {
    this.pendingVolume = Math.min(1, Math.max(0, volume));
    if (this.frame !== null) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = null;
      if (this.pendingVolume !== null) {
        this.node.setVolume(this.pendingVolume);
        this.state = { ...this.state, volume: this.pendingVolume };
        this.pendingVolume = null;
      }
    });
  }

  effectiveBassDb(): number {
    const { bass, smoothGains } = this.state.tone;
    return effectiveToneGainDb(bass.gainDb, this.state.volume, smoothGains);
  }

  effectiveTrebleDb(): number {
    const { treble, smoothGains } = this.state.tone;
    return effectiveToneGainDb(treble.gainDb, this.state.volume, smoothGains);
  }

  boostScale(): number {
    return smoothToneScale(this.state.volume);
  }

  dispose(): void {
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
    this.pendingVolume = null;
  }
}
