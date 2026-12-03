# PowerMusic

An offline-first static web audio player that combines Apple Music's playback experience with
Poweramp's equalizer. Served from GitHub Pages at `https://sushantravjani.github.io/PowerMusic/`.

## Status

Phase 1: project scaffold, cache-first service worker, PWA manifest, IndexedDB library, and
ID3v2/ID3v1, FLAC and MP3 metadata parsing.

Phase 2: the 64-bit DSP engine as an AudioWorklet, Apple Music EQ presets, Equalizer APO import and
export, the AutoEQ loader, and 3-tier preset binding.

Phase 3: the Liquid Glass player UI, the OKLCH ambient mesh, kinetic lyrics (LRC and TTML), lyric
card export, and the pointer gesture router. AutoMix, WSOLA time-stretch and the EQ spline canvas
come in later phases.

## Player (Phase 3)

- **Playback:** one deck. An `HTMLAudioElement` feeds the DSP worklet. Tapping a library row plays
  that track and queues the visible list. Gapless dual-deck scheduling is not built yet.
- **MiniPlayer:** a quick tap expands Now Playing. A leftward or rightward swipe skips. An upward
  swipe expands.
- **Now Playing:** a swipe down collapses it, but only from the artwork, header, or title area and
  only when the lyrics are scrolled to the top.
- **Scrubber:** dragging sideways seeks. Dragging down slows the seek to 0.5×, 0.25×, then 0.1×. A
  tap seeks to that point.
- **Previous:** before 3 s it goes to the previous track. From 3 s on it restarts the track. A
  double tap always goes to the previous track.
- **Quality Badge:** shows Lossless, Hi-Res, or Lossy. Tapping it opens a popover with codec,
  sample rate, bit depth, channels, Sound Check gain, and output. The LIMIT badge lights when the
  limiter is holding gain reduction.
- **Lyrics:** import `.lrc` or `.ttml` per track. Each syllable sweeps as it plays, and lines
  further from the active line blur. Scrolling by hand shows a Sync pill that resumes auto-follow.
  Tapping a line seeks to it. Translations toggle with 文A. A long press on a line enters share
  mode. You can select 1 to 5 consecutive lines and save them as a 1080×1350 PNG.
- **Visuals:** four OKLCH orbs drawn on a canvas, with colours taken from the artwork. Lightness is
  clamped to 0.22–0.58. Motion is off when the OS requests reduced motion.

Lyric parsing is in `src/lyrics/`. TTML uses a small built-in XML reader, so it runs in Node tests.

### Known limits (Phase 3)

- Sound Check uses ReplayGain tags only. It does not measure loudness from the audio yet.
- The Previous button has no hold-to-rewind or fast-forward gesture yet.
- Lyric card text uses system fonts, and the card is not scaled for screen size.
- `prefers-reduced-motion` disables the mesh animation and the sheet transition, but the spring
  scale on artwork still animates.

## DSP engine (Phase 2)

The signal chain runs in `public/worklets/dsp-processor.js`, bundled from `src/worklets/`. Order:

1. Input gain: preamp (±24 dB), Sound Check trim, master volume.
2. Sing vocal attenuator (0–100%). Stem mode subtracts a supplied vocal stem. Spectral mode, which
   is the default and the fallback, attenuates the mid channel between 180 Hz and 4.8 kHz.
3. Parametric EQ: up to 64 Float64 biquads (Peaking, Low/High Shelf, Low/High Pass, Band Pass), with
   per-band L, R or L+R routing. Bands below 100 Hz use transposed direct form II when Increased
   Accuracy is on. Graphic EQ is 5–32 log-spaced bands converted to the same biquads.
4. Bass and treble shelves with Smooth Tone Gains. Boosts scale down toward full volume.
5. Sound Enhancer (side widening above 250 Hz plus a +3 dB shelf at 10 kHz) and L/R balance.
6. Feed-forward compressor, with an optional crossover sidechain. Late Night is one of the presets.
7. Stereo-linked peak limiter at 0 dBFS with a 5 ms lookahead. Latency is 240 samples at 48 kHz and
   does not change when the limiter is off. LIMIT telemetry is sent at 10 Hz and held for 150 ms.

The initial state is passed through `processorOptions`, and later changes go through `MessagePort`.
No `SharedArrayBuffer` is used.

Presets and tools:

- `src/dsp/apple-presets.ts`: 22 Apple EQ presets, built from the table in the blueprint.
- `src/eq/apo.ts`: Equalizer APO parser and exporter. Clamps are reported as warnings.
- `src/eq/autoeq.ts`: AutoEQ index and shard validation and loading.
- `src/audio/routing.ts`: output classification and binding priority, song > device > category.
- `src/audio/sound-check.ts` and `loudness.ts`: −16 LUFS target, true-peak guard, BS.1770-style
  measurement.

IndexedDB schema version 2 adds `presets` and `bindings` stores.

### Known limits

- The blueprint heading says 23 Apple presets, but its table has 22 rows. The 22 rows are
  implemented.
- The AutoEQ index is empty. No profiles are bundled in this build, because the upstream
  measurement sets could not be downloaded from the build environment.
- K-weighting and true-peak coefficients are RBJ-equivalent. They are not yet checked against the
  ITU-R BS.1770 reference vectors.
- Equalizer APO export skips per-channel (L or R) bands, because the exact syntax was not verified.
- The Sound Enhancer constants (width 0.5, air shelf +3 dB) and the Late Night sidechain crossover
  (20 Hz) are chosen values that the blueprint does not specify.
- Blueprint sections 6 (Liquid Glass UI), 8 (kinetic lyrics and OKLCH mesh) and 9 (AutoMix and
  WSOLA) are not implemented yet.

## Commands

```bash
npm install
npm run icons          # regenerate PNG icons from the SVG design (only needed when the icon changes)
npm run dev            # Vite dev server at http://localhost:5173/
npm run typecheck
npm run test:unit      # Vitest: parsers, biquads, DSP chain, limiter, APO, loudness, presets
npm run build          # typecheck, Vite build, precache injection, relative-path check
npm run serve:dist     # serves dist/ at http://localhost:4173/PowerMusic/
npm run test:e2e       # Playwright against the built app under the subpath
npm run test:e2e:dev   # Playwright against the dev server
npm run verify         # everything above except the dev-server run
```

## Hosting rules

- Every asset URL is relative (`./`). `scripts/check-relative-paths.mjs` fails the build on any
  root-absolute reference.
- No `SharedArrayBuffer`, so no COOP/COEP headers are needed. Parameter and telemetry messages use
  `MessagePort`.
- No runtime CDNs. The app makes no cross-origin requests.
- `public/sw.js` is cache-first within the app scope. `scripts/gen-precache.mjs` injects the
  precache list and a content hash as the cache name. Old caches are removed on activation.
- The service worker is registered only in production builds.

## Metadata support in Phase 1

| Format | Tags | Duration | Artwork |
| --- | --- | --- | --- |
| MP3 (ID3v2.3/2.4, ID3v1) | Yes | Xing exact, CBR estimate, or TLEN | APIC |
| FLAC | Vorbis comments | STREAMINFO (exact) | PICTURE |
| M4A, WAV, OGG | Not parsed yet | Not yet | None |

M4A, WAV and OGG files are rejected for now with an "Unsupported" message. Their container parsers
come with playback in a later phase.

## Setup notes

GitHub Pages must use **Settings → Pages → Build and deployment → Source: GitHub Actions**.
