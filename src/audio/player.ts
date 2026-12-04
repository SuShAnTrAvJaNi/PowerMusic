// Playback engine. Tracks are decoded into AudioBuffers and played on a dual-deck scheduler, which
// handles gapless joins, equal-power crossfades, and AutoMix. Only the next track is pre-decoded.
// Finished decks and their buffers are released, and blob URLs are not used for audio at all.
import type { TrackRecord } from '../metadata/types';
import { DspNode } from '../worklets/dsp-node';
import { defaultChainState, type ChainState } from '../worklets/state';
import { soundCheckGainDb, contextForPlayback } from './sound-check';
import { sinkIdOf } from './routing';
import { decodeTrack } from './decode';
import { DeckScheduler } from './scheduler';
import { AnalysisClient, UNKNOWN_ANALYSIS, type TrackAnalysis } from './analysis-client';
import { automixFactor, clampCrossfade } from './automix';
import { analysisWithCache, type AnalysisStore } from './analysis-cache';

export type BlobLoader = (track: TrackRecord) => Promise<Blob>;

export interface LimiterState {
  grDb: number;
  hold: boolean;
}

export interface TransitionSettings {
  crossfadeSec: number;
  automix: boolean;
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
  transition: TransitionSettings;
  scanning: boolean;
}

interface Prepared {
  index: number;
  track: TrackRecord;
  buffer: AudioBuffer;
  analysis: Promise<TrackAnalysis>;
}

type Listener = () => void;

const SCAN_TICK_MS = 180;
const SCAN_SPEED = 4;
const SCAN_SNIPPET_SEC = 0.085;

export class Player {
  private readonly loadBlob: BlobLoader;
  private readonly analysis: AnalysisClient;
  private readonly analysisStore: AnalysisStore | null;
  private readonly listeners = new Set<Listener>();
  private readonly analysisCache = new Map<string, Promise<TrackAnalysis>>();
  private context: AudioContext | null = null;
  private dsp: DspNode | null = null;
  private scheduler: DeckScheduler | null = null;
  private graphReady: Promise<void> | null = null;
  private queue: TrackRecord[] = [];
  private index = -1;
  private pendingIndex: number | null = null;
  private prepared: Prepared | null = null;
  private loadToken = 0;
  private chain: ChainState = defaultChainState();
  private limiter: LimiterState = { grDb: 0, hold: false };
  private error: string | null = null;
  private dspError: string | null = null;
  private transitionSettings: TransitionSettings = { crossfadeSec: 0, automix: false };
  private scanning = false;
  private scanDirection: 1 | -1 = 1;
  private scanPos = 0;
  private scanTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    loadBlob: BlobLoader,
    analysis: AnalysisClient = new AnalysisClient(),
    analysisStore: AnalysisStore | null = null,
  ) {
    this.loadBlob = loadBlob;
    this.analysis = analysis;
    this.analysisStore = analysisStore;
  }

  get track(): TrackRecord | null {
    return this.queue[this.index] ?? null;
  }

  get currentTime(): number {
    if (this.scanning) return this.scanPos;
    return this.scheduler?.position() ?? 0;
  }

  get duration(): number {
    const scheduled = this.scheduler?.duration ?? 0;
    return scheduled > 0 ? scheduled : (this.track?.durationSec ?? 0);
  }

  get playing(): boolean {
    return (this.scheduler?.hasActive ?? false) && (this.scheduler?.running ?? false);
  }

  // Dual L/R analysers on the post-DSP signal. Null until the audio graph has been built.
  get analyserNodes(): { left: AnalyserNode; right: AnalyserNode } | null {
    return this.scheduler?.analyserNodes ?? null;
  }

  // The DSP worklet node, which Milkdrop connects to. Null if the worklet failed to load.
  get outputNode(): AudioNode | null {
    return this.dsp?.audioNode ?? null;
  }

  get audioContext(): AudioContext | null {
    return this.context;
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
      error: this.error ?? this.dspError,
      transition: this.transitionSettings,
      scanning: this.scanning,
    };
  }

  // Must run inside a user gesture so the AudioContext can start.
  async playQueue(queue: TrackRecord[], index: number): Promise<void> {
    const track = queue[index];
    if (!track) return;
    const token = ++this.loadToken;
    this.stopScanning(false);
    this.queue = queue;
    this.index = index;
    this.pendingIndex = null;
    this.error = null;
    this.emit();

    await this.ensureAudioGraph();
    const prepared = await this.takePrepared(index, track);
    if (token !== this.loadToken || !this.scheduler) return;

    this.scheduler.play({ id: track.id, buffer: prepared.buffer });
    this.scheduleSoundCheck(index);
    this.emit();
    void this.prepareNext();
  }

  async toggle(): Promise<void> {
    if (!this.track) return;
    await this.ensureAudioGraph();
    if (!this.scheduler?.hasActive) {
      await this.playQueue(this.queue, this.index);
      return;
    }
    if (this.playing) {
      await this.scheduler.pause();
    } else {
      await this.scheduler.resume();
    }
    this.emit();
  }

  seek(seconds: number): void {
    if (!Number.isFinite(seconds) || this.scanning) return;
    this.scheduler?.seek(seconds);
    this.emit();
  }

  async next(): Promise<void> {
    if (this.index + 1 < this.queue.length) {
      await this.playQueue(this.queue, this.index + 1);
    } else {
      this.scheduler?.stop();
      this.emit();
    }
  }

  async previous(): Promise<void> {
    if (this.index > 0) {
      await this.playQueue(this.queue, this.index - 1);
    } else {
      this.seek(0);
    }
  }

  // Hold-to-scan: while held, short previews play every ~180 ms at about 4× speed.
  scanStart(direction: 1 | -1): void {
    if (this.scanning || !this.scheduler?.hasActive || !this.playing) return;
    this.scanning = true;
    this.scanDirection = direction;
    this.scanPos = this.scheduler.position();
    this.scheduler.setMuted(true);
    this.scanTick();
    this.scanTimer = setInterval(() => this.scanTick(), SCAN_TICK_MS);
    this.emit();
  }

  // Release resumes normal playback at the scanned position.
  scanStop(): void {
    this.stopScanning(true);
  }

  setTransition(patch: Partial<TransitionSettings>): void {
    const next = { ...this.transitionSettings, ...patch };
    this.transitionSettings = { crossfadeSec: clampCrossfade(next.crossfadeSec), automix: next.automix };
    this.emit();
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
    this.stopScanning(false);
    this.scheduler?.dispose();
    this.scheduler = null;
    this.dsp?.dispose();
    this.dsp = null;
    this.analysis.dispose();
    this.analysisCache.clear();
    this.prepared = null;
    this.listeners.clear();
    void this.context?.close();
    this.context = null;
  }

  private stopScanning(commit: boolean): void {
    if (!this.scanning) return;
    if (this.scanTimer !== null) clearInterval(this.scanTimer);
    this.scanTimer = null;
    this.scanning = false;
    this.scheduler?.setMuted(false);
    if (commit) this.scheduler?.seek(this.scanPos);
    this.emit();
  }

  private scanTick(): void {
    const scheduler = this.scheduler;
    if (!scheduler) return;
    const step = (SCAN_SPEED * SCAN_TICK_MS) / 1000;
    const duration = scheduler.duration;
    this.scanPos = Math.min(Math.max(0, this.scanPos + this.scanDirection * step), duration);
    scheduler.preview(this.scanPos, SCAN_SNIPPET_SEC);
    this.emit();
  }

  private async ensureAudioGraph(): Promise<void> {
    if (!this.context) {
      this.context = new AudioContext({ latencyHint: 'playback' });
    }
    if (this.context.state === 'suspended') {
      await this.context.resume();
    }
    if (!this.graphReady) {
      this.graphReady = this.buildGraph();
    }
    await this.graphReady;
  }

  private async buildGraph(): Promise<void> {
    const context = this.context;
    if (!context) throw new Error('Audio context is not ready');
    try {
      const node = await DspNode.create(context, this.chain);
      node.onLimiter((telemetry) => {
        this.limiter = { grDb: telemetry.grDb, hold: telemetry.hold };
        this.emit();
      });
      node.audioNode.connect(context.destination);
      this.dsp = node;
    } catch (error) {
      this.dspError = `Equalizer unavailable: ${error instanceof Error ? error.message : String(error)}`;
    }

    const scheduler = new DeckScheduler(context, this.dsp?.audioNode ?? null, context.destination);
    scheduler.onTrackChange = () => this.handleTrackChange();
    scheduler.onNeedNext = () => {
      void this.advance();
    };
    scheduler.onEnded = () => this.handleEnded();
    this.scheduler = scheduler;
    this.emit();
  }

  private async takePrepared(index: number, track: TrackRecord): Promise<Prepared> {
    const hit = this.prepared;
    if (hit && hit.index === index && hit.track.id === track.id) {
      this.prepared = null;
      return hit;
    }
    this.prepared = null;
    return this.decodeEntry(track, index);
  }

  private async decodeEntry(track: TrackRecord, index: number): Promise<Prepared> {
    const context = this.context;
    if (!context) throw new Error('Audio context is not ready');
    const blob = await this.loadBlob(track);
    const buffer = await decodeTrack(context, blob);
    return { index, track, buffer, analysis: this.analysisFor(track, buffer) };
  }

  private analysisFor(track: TrackRecord, buffer: AudioBuffer): Promise<TrackAnalysis> {
    const cached = this.analysisCache.get(track.id);
    if (cached) return cached;
    const promise = analysisWithCache(this.analysisStore, track.fingerprint, () => this.analysis.analyse(buffer));
    this.analysisCache.set(track.id, promise);
    return promise;
  }

  // Pre-decodes only the next track, so memory holds at most two decoded buffers.
  private async prepareNext(): Promise<void> {
    const queue = this.queue;
    const nextIndex = this.index + 1;
    const track = queue[nextIndex];
    if (!track) {
      this.prepared = null;
      return;
    }
    if (this.prepared?.index === nextIndex && this.prepared.track.id === track.id) return;
    try {
      const prepared = await this.decodeEntry(track, nextIndex);
      if (this.queue === queue && this.index + 1 === nextIndex) this.prepared = prepared;
    } catch (error) {
      this.error = `Could not prepare next track: ${error instanceof Error ? error.message : String(error)}`;
      this.emit();
    }
  }

  // Called when the active track is near its end. Schedules the next track's transition.
  private async advance(): Promise<void> {
    const scheduler = this.scheduler;
    const queue = this.queue;
    const fromIndex = this.index;
    const nextIndex = fromIndex + 1;
    const current = queue[fromIndex];
    const track = queue[nextIndex];
    if (!scheduler || !current || !track) return;

    const token = this.loadToken;
    let next = this.prepared;
    if (!next || next.index !== nextIndex || next.track.id !== track.id) {
      try {
        next = await this.decodeEntry(track, nextIndex);
      } catch {
        return;
      }
    }
    this.prepared = null;

    let buffer = next.buffer;
    const settings = this.transitionSettings;
    if (settings.automix) {
      const outgoing = await (this.analysisCache.get(current.id) ?? Promise.resolve(UNKNOWN_ANALYSIS));
      const incoming = await next.analysis;
      const factor = automixFactor(outgoing.bpm, incoming.bpm);
      if (factor !== 1) buffer = await this.analysis.stretch(buffer, factor);
    }

    if (token !== this.loadToken || this.scheduler !== scheduler || this.queue !== queue) return;
    const started = scheduler.transition(
      { id: track.id, buffer },
      { crossfadeSec: settings.crossfadeSec, bassSwap: settings.automix },
    );
    if (started) this.pendingIndex = nextIndex;
  }

  private handleTrackChange(): void {
    if (this.pendingIndex !== null) {
      this.index = this.pendingIndex;
      this.pendingIndex = null;
    }
    this.scheduleSoundCheck(this.index);
    void this.prepareNext();
    this.emit();
  }

  // Finished without a scheduled transition. Either the last track ended, or the next was unavailable.
  private handleEnded(): void {
    if (this.index + 1 < this.queue.length) {
      void this.next();
      return;
    }
    this.scheduler?.stop();
    this.emit();
  }

  private scheduleSoundCheck(index: number): void {
    const track = this.queue[index];
    if (!track) return;
    this.applySoundCheck(index, null);
    const pending = this.analysisCache.get(track.id);
    void pending?.then((analysis) => {
      if (this.queue[this.index]?.id === track.id) this.applySoundCheck(this.index, analysis);
    });
  }

  // Measured loudness wins when the worker has produced it. ReplayGain tags are the fallback.
  private applySoundCheck(index: number, analysis: TrackAnalysis | null): void {
    const track = this.queue[index];
    if (!track) return;
    const queue = this.queue;
    const album = track.album;
    const sequentialAlbum = album !== '' && queue.every((item) => item.album === album);
    const context = contextForPlayback(sequentialAlbum);
    const replayGainDb =
      context === 'album' ? (track.replayGain.albumGainDb ?? track.replayGain.trackGainDb) : track.replayGain.trackGainDb;
    const tagPeak = context === 'album' ? (track.replayGain.albumPeak ?? track.replayGain.trackPeak) : track.replayGain.trackPeak;
    const tagPeakDb = tagPeak !== undefined && tagPeak > 0 ? 20 * Math.log10(tagPeak) : Number.NaN;
    const truePeakDb = analysis && Number.isFinite(analysis.truePeakDb) ? analysis.truePeakDb : tagPeakDb;
    const soundCheckDb = soundCheckGainDb({
      context,
      measuredLufs: analysis?.lufs ?? Number.NaN,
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
