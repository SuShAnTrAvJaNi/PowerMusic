// Single-deck playback. An HTMLAudioElement feeds a MediaElementAudioSourceNode, which feeds the
// DSP worklet, which feeds the destination. If the worklet cannot load, audio plays unprocessed
// and the failure is reported in the snapshot. Gapless dual-deck scheduling is a later phase.
import type { TrackRecord } from '../metadata/types';
import { DspNode } from '../worklets/dsp-node';
import { defaultChainState, type ChainState } from '../worklets/state';
import { soundCheckGainDb, contextForPlayback } from './sound-check';
import { sinkIdOf } from './routing';

export type BlobLoader = (track: TrackRecord) => Promise<Blob>;

export interface LimiterState {
  grDb: number;
  hold: boolean;
}

export interface PlayerSnapshot {
  track: TrackRecord | null;
  playing: boolean;
  currentTime: number;
  duration: number;
  index: number;
  queueLength: number;
  chain: ChainState;
  limiter: LimiterState;
  contextState: AudioContextState | 'none';
  outputId: string;
  error: string | null;
}

type Listener = () => void;

export class Player {
  readonly audio: HTMLAudioElement;

  private readonly loadBlob: BlobLoader;
  private readonly listeners = new Set<Listener>();
  private context: AudioContext | null = null;
  private source: MediaElementAudioSourceNode | null = null;
  private dsp: DspNode | null = null;
  private dspLoading: Promise<void> | null = null;
  private objectUrl: string | null = null;
  private queue: TrackRecord[] = [];
  private index = -1;
  private loadToken = 0;
  private chain: ChainState = defaultChainState();
  private limiter: LimiterState = { grDb: 0, hold: false };
  private error: string | null = null;

  constructor(loadBlob: BlobLoader, audio: HTMLAudioElement = new Audio()) {
    this.loadBlob = loadBlob;
    this.audio = audio;
    audio.preload = 'auto';
    for (const name of ['play', 'pause', 'durationchange', 'timeupdate', 'seeked'] as const) {
      audio.addEventListener(name, () => this.emit());
    }
    audio.addEventListener('ended', () => {
      void this.next();
    });
    audio.addEventListener('error', () => {
      this.error = 'This file could not be played.';
      this.emit();
    });
  }

  get track(): TrackRecord | null {
    return this.queue[this.index] ?? null;
  }

  get currentTime(): number {
    return this.audio.currentTime;
  }

  get duration(): number {
    return Number.isFinite(this.audio.duration) ? this.audio.duration : 0;
  }

  get playing(): boolean {
    return !this.audio.paused;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  snapshot(): PlayerSnapshot {
    const context = this.context;
    return {
      track: this.track,
      playing: this.playing,
      currentTime: this.currentTime,
      duration: this.duration,
      index: this.index,
      queueLength: this.queue.length,
      chain: this.chain,
      limiter: this.limiter,
      contextState: context ? context.state : 'none',
      outputId: context ? sinkIdOf(context) : '',
      error: this.error,
    };
  }

  // Must run inside a user gesture so the AudioContext can start.
  async playQueue(queue: TrackRecord[], index: number): Promise<void> {
    const track = queue[index];
    if (!track) return;
    const token = ++this.loadToken;
    this.queue = queue;
    this.index = index;
    this.error = null;
    this.emit();

    await this.ensureAudioGraph();
    const blob = await this.loadBlob(track);
    if (token !== this.loadToken) return;

    this.setSource(blob);
    this.applySoundCheck(queue, index);
    await this.audio.play();
    this.emit();
  }

  async toggle(): Promise<void> {
    if (!this.track) return;
    if (this.playing) {
      this.audio.pause();
      return;
    }
    await this.ensureAudioGraph();
    await this.audio.play();
  }

  seek(seconds: number): void {
    if (!Number.isFinite(seconds)) return;
    this.audio.currentTime = Math.min(Math.max(0, seconds), this.duration || seconds);
    this.emit();
  }

  async next(): Promise<void> {
    if (this.index + 1 < this.queue.length) {
      await this.playQueue(this.queue, this.index + 1);
    } else {
      this.audio.pause();
      this.seek(0);
    }
  }

  async previous(): Promise<void> {
    if (this.index > 0) {
      await this.playQueue(this.queue, this.index - 1);
    } else {
      this.seek(0);
    }
  }

  setVolume(volume: number): void {
    this.updateChain({ volume: Math.min(1, Math.max(0, volume)) });
  }

  updateChain(patch: Partial<ChainState>): void {
    this.chain = { ...this.chain, ...patch };
    this.dsp?.setState(this.chain);
    this.emit();
  }

  dispose(): void {
    this.audio.pause();
    this.releaseObjectUrl();
    this.dsp?.dispose();
    this.dsp = null;
    this.listeners.clear();
    void this.context?.close();
    this.context = null;
  }

  private async ensureAudioGraph(): Promise<void> {
    if (!this.context) {
      this.context = new AudioContext({ latencyHint: 'playback' });
    }
    if (this.context.state === 'suspended') {
      await this.context.resume();
    }
    if (!this.source) {
      this.source = this.context.createMediaElementSource(this.audio);
    }
    if (!this.dspLoading) {
      const context = this.context;
      this.dspLoading = this.connectDsp().catch((error: unknown) => {
        this.error = `Equalizer unavailable: ${error instanceof Error ? error.message : String(error)}`;
        this.source?.connect(context.destination);
        this.emit();
      });
    }
    await this.dspLoading;
  }

  private async connectDsp(): Promise<void> {
    const context = this.context;
    const source = this.source;
    if (!context || !source) throw new Error('Audio context is not ready');
    const node = await DspNode.create(context, this.chain);
    node.onLimiter((telemetry) => {
      this.limiter = { grDb: telemetry.grDb, hold: telemetry.hold };
      this.emit();
    });
    source.connect(node.audioNode);
    node.audioNode.connect(context.destination);
    this.dsp = node;
  }

  private setSource(blob: Blob): void {
    this.releaseObjectUrl();
    this.objectUrl = URL.createObjectURL(blob);
    this.audio.src = this.objectUrl;
    this.audio.load();
  }

  private releaseObjectUrl(): void {
    if (this.objectUrl) {
      URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = null;
    }
  }

  private applySoundCheck(queue: TrackRecord[], index: number): void {
    const track = queue[index];
    if (!track) return;
    const album = track.album;
    const sequentialAlbum = album !== '' && queue.every((item) => item.album === album);
    const context = contextForPlayback(sequentialAlbum);
    const replayGainDb =
      context === 'album' ? track.replayGain.albumGainDb ?? track.replayGain.trackGainDb : track.replayGain.trackGainDb;
    const peak = context === 'album' ? track.replayGain.albumPeak ?? track.replayGain.trackPeak : track.replayGain.trackPeak;
    const truePeakDb = peak !== undefined && peak > 0 ? 20 * Math.log10(peak) : Number.NaN;
    const soundCheckDb = soundCheckGainDb({
      context,
      measuredLufs: Number.NaN,
      truePeakDb,
      replayGainDb,
    });
    this.chain = { ...this.chain, soundCheckDb };
    this.dsp?.setState(this.chain);
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}
