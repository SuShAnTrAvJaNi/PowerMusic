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
