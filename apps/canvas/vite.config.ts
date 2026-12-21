import { defineConfig, loadEnv } from 'vite';

// Packaged Even Hub apps load from local files, so emit one classic (non-module) script with
// relative paths; scripts/inline.mjs then inlines it into index.html (a module script or a
// separate file can leave a packaged app blank).
// There is no pairing: the receive-only hub token is baked in at build time from .env
// (VITE_CANVAS_TOKEN, written by the hub setup). A build without it fails here, loudly.
export default defineConfig(({ command, mode }) => {
  if (command === 'build') {
    const env = loadEnv(mode, process.cwd(), 'VITE_');
    const tok = env.VITE_CANVAS_TOKEN || process.env.VITE_CANVAS_TOKEN || '';
    if (!/^[A-Za-z0-9_\-.~]{16,}$/.test(tok)) {
      throw new Error('\n\n*** VITE_CANVAS_TOKEN is missing or malformed. It must be in .env (written by the Canvas hub setup). Refusing to build an app that cannot connect. ***\n');
    }
  }
  return {
    base: './',
    build: {
      outDir: 'dist',
      target: 'es2020',
      modulePreload: false,
      cssCodeSplit: false,
      assetsInlineLimit: 0,
      rollupOptions: { output: { format: 'iife', entryFileNames: 'app.js' } },
    },
    server: { host: '127.0.0.1', port: 5213, strictPort: true },
  };
});
