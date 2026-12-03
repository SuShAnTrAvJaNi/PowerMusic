// Bundles the AudioWorklet processor and everything it imports into one classic script.
// AudioWorklet modules cannot rely on Vite's module graph, so the processor ships as a single
// self-contained file at public/worklets/dsp-processor.js (copied to dist/ by Vite).
import { build } from 'esbuild';

await build({
  entryPoints: ['src/worklets/dsp-processor.ts'],
  bundle: true,
  format: 'iife',
  target: 'es2020',
  platform: 'browser',
  outfile: 'public/worklets/dsp-processor.js',
  legalComments: 'none',
  sourcemap: false,
  logLevel: 'warning',
});

console.log('built public/worklets/dsp-processor.js');
