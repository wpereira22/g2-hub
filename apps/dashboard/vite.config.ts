import { defineConfig } from 'vite';

// Packaged Even Hub apps load from local files, so emit one classic (non-module) script with
// relative paths; scripts/inline.mjs then inlines it into index.html (a module script or a
// separate file can leave a packaged app blank).
export default defineConfig({
  base: './',
  build: {
    outDir: 'dist',
    target: 'es2020',
    modulePreload: false,
    cssCodeSplit: false,
    assetsInlineLimit: 0,
    rollupOptions: { output: { format: 'iife', entryFileNames: 'app.js' } },
  },
  server: { host: '127.0.0.1', port: 5203, strictPort: true },
});
