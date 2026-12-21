import { defineConfig } from 'vite';
export default defineConfig({ base: './', build: { outDir: 'dist', target: 'es2020', assetsInlineLimit: 0 }, server: { host: '127.0.0.1', port: 5199, strictPort: true } });
