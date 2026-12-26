export default {
  base: './',
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 2000 },
  // TTFLoader imports opentype.js from a CDN; use the installed copy so the app works offline.
  resolve: { alias: { 'https://cdn.jsdelivr.net/npm/opentype.js@1.3.4/+esm': 'opentype.js' } },
};
