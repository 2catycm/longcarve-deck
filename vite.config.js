// 登壇 Dengtan — Vite config.
//
// Scope on purpose: Vite owns the THIRD-PARTY JS bundle only (src/deps.js →
// dist/deps.js, one classic IIFE). It does NOT own the HTML. build.py keeps
// assembling index.html from deck.toml + sections/ + edits.json, because that
// contract is what makes a talk a directory instead of a webapp, and porting it
// to JS would buy nothing.
//
// So this is `build.lib` in IIFE format, not the usual SPA build, and
// vite-plugin-singlefile is deliberately unused: our "single file" is produced
// by build.py inlining, one layer up.
import { defineConfig } from 'vite'

export default defineConfig({
  build: {
    lib: {
      entry: 'src/deps.js',
      name: 'DengtanDeps',
      formats: ['iife'],
      fileName: () => 'deps.js',
    },
    outDir: 'dist',
    emptyOutDir: true,
    // build.py inlines this into a <script> tag, so a sourcemap would be dead
    // weight in every exported deck.
    sourcemap: false,
    minify: 'esbuild',
    // Never split: build.py inlines exactly one file.
    rollupOptions: { output: { inlineDynamicImports: true } },
    chunkSizeWarningLimit: 8000,
  },
})
