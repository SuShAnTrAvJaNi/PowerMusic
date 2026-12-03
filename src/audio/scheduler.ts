// Dual-deck scheduler. Each deck is an AudioBufferSourceNode feeding a 24 dB/oct high-pass pair
// and a deck gain, all summed on a bus into the DSP chain. Transitions are scheduled on the
// AudioContext clock, so gapless joins and crossfades are sample-accurate regardless of JS timing.
// Pause suspends the context, which freezes the clock, so positions stay correct without bookkeeping.
import {
  BASS_SWAP_END_HZ,
  BASS_SWAP_START_HZ,
  HIGHPASS_24DB_Q,
  bassSwapCutoffHz,
  effectiveCrossfade,
  equalPowerCurves,
  transitionStartSec,
} from './automix';

export interface SchedulerTrack {
  id: string;
  buffer: AudioBuffer;
}

export interface TransitionOptions {
  crossfadeSec: number;
  bassSwap: boolean;
}

export interface SchedulerAnalysers {
  left: AnalyserNode;
  right: AnalyserNode;
}

// Called this many seconds before the active track ends, so the next track can be scheduled.
export const NEED_NEXT_SEC = 13;
const CURVE_POINTS = 128;
const TICK_MS = 200;
const END_EPSILON_SEC = 0.02;
const SNIPPET_FADE_SEC = 0.005;

interface Deck {
  track: SchedulerTrack | null;
  hp1: BiquadFilterNode;
  hp2: BiquadFilterNode;
  gain: GainNode;
  source: AudioBufferSourceNode | null;
  startCtx: number;
  offset: number;
  endNotified: boolean;
  needNextNotified: boolean;
  released: boolean;
}

interface PendingTransition {
  deck: Deck;
  at: number;
}

interface FadingDeck {
  deck: Deck;
  endAt: number;
}

// Rising 20 → 200 Hz for the outgoing deck, falling 200 → 20 Hz for the incoming deck.
export function bassSwapCurve(rising: boolean): Float32Array {
  const curve = new Float32Array(CURVE_POINTS);
  for (let i = 0; i < CURVE_POINTS; i++) {
    const t = i / (CURVE_POINTS - 1);
    curve[i] = bassSwapCutoffHz(rising ? t : 1 - t);
  }
  return curve;
}

export class DeckScheduler {
  onTrackChange: ((track: SchedulerTrack) => void) | null = null;
  onNeedNext: (() => void) | null = null;
  onEnded: (() => void) | null = null;

  private readonly context: AudioContext;
  private readonly bus: GainNode;
  private readonly silent: GainNode;
  private readonly analysers: SchedulerAnalysers;
  private active: Deck | null = null;
  private pending: PendingTransition | null = null;
  private fading: FadingDeck[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;

  // `chain` is the DSP node (or null if the worklet is unavailable). The analysers tap the
  // post-DSP signal through a channel splitter, and their output goes to a silent sink so they
  // keep processing without being audible.
  constructor(context: AudioContext, chain: AudioNode | null, destination: AudioNode) {
    this.context = context;
    this.bus = context.createGain();
    this.bus.connect(chain ?? destination);

    const tap: AudioNode = chain ?? this.bus;
    const splitter = context.createChannelSplitter(2);
    tap.connect(splitter);
    this.analysers = { left: context.createAnalyser(), right: context.createAnalyser() };
    splitter.connect(this.analysers.left, 0);
    splitter.connect(this.analysers.right, 1);

    this.silent = context.createGain();
    this.silent.gain.value = 0;
    this.analysers.left.connect(this.silent);
    this.analysers.right.connect(this.silent);
    this.silent.connect(destination);
  }

  get running(): boolean {
    return this.context.state === 'running';
  }

  get hasActive(): boolean {
    return this.active !== null;
  }

  get duration(): number {
    return this.active?.track?.buffer.duration ?? 0;
  }

  get analyserNodes(): SchedulerAnalysers {
    return this.analysers;
  }

  // Current playback position in seconds on the active deck.
  position(): number {
    this.settle();
    const deck = this.active;
    if (!deck?.track) return 0;
    const elapsed = Math.max(0, this.context.currentTime - deck.startCtx);
    return Math.min(deck.track.buffer.duration, deck.offset + elapsed);
  }

  play(track: SchedulerTrack, offset = 0): void {
    this.cancelPending();
    this.releaseFading(this.context.currentTime, true);
    const previous = this.active;
    this.active = null;
    if (previous) this.releaseDeck(previous);

    const deck = this.createDeck(track);
    this.active = deck;
    const now = this.context.currentTime;
    this.startDeck(deck, now, clampOffset(offset, track.buffer.duration));
    this.startTicker();
  }

  // Schedules `track` to follow the active track. Returns false if a transition is already queued.
  transition(track: SchedulerTrack, options: TransitionOptions): boolean {
    const outgoing = this.active;
    if (!outgoing?.track) {
      this.play(track);
      return true;
    }
    if (this.pending) return false;

    const now = this.context.currentTime;
    const remaining = Math.max(0, outgoing.track.buffer.duration - this.position());
    const fade = effectiveCrossfade(options.crossfadeSec, remaining, track.buffer.duration);
    const startAt = now + transitionStartSec(remaining, fade);
    const incoming = this.createDeck(track);

    if (fade > 0) {
      const { fadeIn, fadeOut } = equalPowerCurves(CURVE_POINTS);
      const endAt = startAt + fade;
      incoming.gain.gain.setValueAtTime(0, now);
      incoming.gain.gain.setValueCurveAtTime(fadeIn, startAt, fade);
      outgoing.gain.gain.setValueAtTime(1, now);
      outgoing.gain.gain.setValueCurveAtTime(fadeOut, startAt, fade);
      if (options.bassSwap) {
        const outgoingCurve = bassSwapCurve(true);
        const incomingCurve = bassSwapCurve(false);
        for (const hp of [outgoing.hp1, outgoing.hp2]) {
          hp.frequency.setValueAtTime(BASS_SWAP_START_HZ, now);
          hp.frequency.setValueCurveAtTime(outgoingCurve, startAt, fade);
        }
        for (const hp of [incoming.hp1, incoming.hp2]) {
          hp.frequency.setValueAtTime(BASS_SWAP_END_HZ, now);
          hp.frequency.setValueCurveAtTime(incomingCurve, startAt, fade);
        }
      }
      outgoing.source?.stop(endAt);
      this.fading.push({ deck: outgoing, endAt });
    } else {
      incoming.gain.gain.setValueAtTime(1, now);
      this.fading.push({ deck: outgoing, endAt: now + remaining });
    }

    this.startDeck(incoming, startAt, 0);
    this.pending = { deck: incoming, at: startAt };
    this.startTicker();
    return true;
  }

  seek(seconds: number): void {
    const deck = this.active;
    if (!deck?.track) return;
    const now = this.context.currentTime;
    this.cancelPending();
    this.releaseFading(now, true);
    this.stopSource(deck);
    this.resetDeck(deck, now);
    deck.endNotified = false;
    deck.needNextNotified = false;
    this.startDeck(deck, now, clampOffset(seconds, deck.track.buffer.duration));
  }

  // Mutes the active deck while scanning. Previews play through the bus instead.
  setMuted(muted: boolean): void {
    const deck = this.active;
    if (!deck) return;
    const now = this.context.currentTime;
    deck.gain.gain.cancelScheduledValues(now);
    deck.gain.gain.setValueAtTime(muted ? 0 : 1, now);
  }

  // Plays a short snippet at `offset`, used by hold-to-scan.
  preview(offset: number, durationSec: number): void {
    const track = this.active?.track;
    if (!track || durationSec <= 0) return;
    const now = this.context.currentTime;
    const source = this.context.createBufferSource();
    const envelope = this.context.createGain();
    source.buffer = track.buffer;
    envelope.gain.setValueAtTime(0, now);
    envelope.gain.linearRampToValueAtTime(1, now + SNIPPET_FADE_SEC);
    envelope.gain.setValueAtTime(1, now + Math.max(SNIPPET_FADE_SEC, durationSec - SNIPPET_FADE_SEC));
    envelope.gain.linearRampToValueAtTime(0, now + durationSec);
    source.connect(envelope);
    envelope.connect(this.bus);
    source.start(now, clampOffset(offset, track.buffer.duration));
    source.stop(now + durationSec);
    source.onended = () => {
      source.disconnect();
      envelope.disconnect();
    };
  }

  // Suspending the context freezes the clock, so position stays correct while paused.
  async pause(): Promise<void> {
    if (this.context.state === 'running') await this.context.suspend();
  }

  async resume(): Promise<void> {
    if (this.context.state !== 'running') await this.context.resume();
  }

  stop(): void {
    this.cancelPending();
    this.releaseFading(this.context.currentTime, true);
    if (this.active) this.releaseDeck(this.active);
    this.active = null;
    this.stopTicker();
  }

  dispose(): void {
    this.stop();
    this.bus.disconnect();
    this.silent.disconnect();
    this.analysers.left.disconnect();
    this.analysers.right.disconnect();
  }

  private createDeck(track: SchedulerTrack | null): Deck {
    const hp1 = this.context.createBiquadFilter();
    hp1.type = 'highpass';
    hp1.frequency.value = BASS_SWAP_START_HZ;
    hp1.Q.value = HIGHPASS_24DB_Q[0];
    const hp2 = this.context.createBiquadFilter();
    hp2.type = 'highpass';
    hp2.frequency.value = BASS_SWAP_START_HZ;
    hp2.Q.value = HIGHPASS_24DB_Q[1];
    const gain = this.context.createGain();
    hp1.connect(hp2);
    hp2.connect(gain);
    gain.connect(this.bus);
    return {
      track,
      hp1,
      hp2,
      gain,
      source: null,
      startCtx: 0,
      offset: 0,
      endNotified: false,
      needNextNotified: false,
      released: false,
    };
  }

  private startDeck(deck: Deck, when: number, offset: number): void {
    const track = deck.track;
    if (!track) return;
    const source = this.context.createBufferSource();
    source.buffer = track.buffer;
    source.connect(deck.hp1);
    source.start(when, offset);
    deck.source = source;
    deck.startCtx = when;
    deck.offset = offset;
  }

  private stopSource(deck: Deck): void {
    if (!deck.source) return;
    try {
      deck.source.stop();
    } catch {
      // The source never started, so there is nothing to stop.
    }
    deck.source.disconnect();
    deck.source = null;
  }

  private resetDeck(deck: Deck, now: number): void {
    deck.gain.gain.cancelScheduledValues(now);
    deck.gain.gain.setValueAtTime(1, now);
    for (const hp of [deck.hp1, deck.hp2]) {
      hp.frequency.cancelScheduledValues(now);
      hp.frequency.setValueAtTime(BASS_SWAP_START_HZ, now);
    }
  }

  // Frees a deck's nodes and drops its track reference, so the buffer can be garbage-collected.
  private releaseDeck(deck: Deck): void {
    if (deck.released) return;
    deck.released = true;
    this.stopSource(deck);
    deck.hp1.disconnect();
    deck.hp2.disconnect();
    deck.gain.disconnect();
    deck.track = null;
  }

  private cancelPending(): void {
    const pending = this.pending;
    if (!pending) return;
    this.pending = null;
    this.releaseDeck(pending.deck);
    const now = this.context.currentTime;
    const outgoing = this.active;
    if (outgoing) {
      this.resetDeck(outgoing, now);
      this.fading = this.fading.filter((entry) => entry.deck !== outgoing);
    }
  }

  private releaseFading(now: number, all: boolean): void {
    const remaining: FadingDeck[] = [];
    for (const entry of this.fading) {
      if (all || entry.endAt <= now) {
        this.releaseDeck(entry.deck);
      } else {
        remaining.push(entry);
      }
    }
    this.fading = remaining;
  }

  // Promotes a queued incoming deck once its start time has passed.
  private settle(): void {
    const now = this.context.currentTime;
    const pending = this.pending;
    if (pending && now >= pending.at) {
      this.pending = null;
      this.active = pending.deck;
      if (pending.deck.track) this.onTrackChange?.(pending.deck.track);
    }
    this.releaseFading(now, false);
  }

  private startTicker(): void {
    if (this.timer !== null) return;
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  private stopTicker(): void {
    if (this.timer === null) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  private tick(): void {
    this.settle();
    const deck = this.active;
    if (!deck?.track) {
      if (!this.pending) this.stopTicker();
      return;
    }
    if (!this.running || this.pending) return;

    const remaining = deck.track.buffer.duration - this.position();
    if (!deck.needNextNotified && remaining <= NEED_NEXT_SEC) {
      deck.needNextNotified = true;
      this.onNeedNext?.();
    }
    if (!deck.endNotified && remaining <= END_EPSILON_SEC) {
      deck.endNotified = true;
      this.onEnded?.();
    }
  }
}

function clampOffset(seconds: number, duration: number): number {
  if (!Number.isFinite(seconds)) return 0;
  return Math.min(Math.max(0, seconds), Math.max(0, duration - 0.01));
}
