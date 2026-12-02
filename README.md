# PowerMusic

An offline-first static web audio player that combines Apple Music's playback experience with
Poweramp's equalizer. Served from GitHub Pages at `https://sushantravjani.github.io/PowerMusic/`.

## Status

Phase 1: project scaffold, cache-first service worker, PWA manifest, IndexedDB library, and
ID3v2/ID3v1, FLAC and MP3 metadata parsing. Playback, the DSP engine, the equalizer and the
visuals come in later phases.

## Commands

```bash
npm install
npm run icons          # regenerate PNG icons from the SVG design (only needed when the icon changes)
npm run dev            # Vite dev server at http://localhost:5173/
npm run typecheck
npm run test:unit      # Vitest: ID3, container and format parsers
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
come with the decode path in Phase 2.

## Setup notes

GitHub Pages must use **Settings → Pages → Build and deployment → Source: GitHub Actions**.
