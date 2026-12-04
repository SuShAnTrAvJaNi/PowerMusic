import { defineConfig } from 'vite';

// GitHub Pages serves the app from a subpath (https://<user>.github.io/<repo>/).
// base './' makes every emitted URL relative, so the build runs from any folder.
export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
    outDir: 'dist',
    assetsDir: 'assets',
    emptyOutDir: true,
    sourcemap: false,
    // The Butterchurn preset pack is a lazy chunk (~650 kB). It loads only when Milkdrop is opened,
    // and the service worker caches it at runtime, so it stays out of the precache.
    chunkSizeWarningLimit: 1000,
  },
  worker: {
    format: 'es',
  },
  server: {
    port: 5173,
    strictPort: true,
  },
  preview: {
    port: 4173,
    strictPort: true,
  },
});
