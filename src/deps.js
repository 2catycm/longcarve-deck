// 登壇 Dengtan — third-party deps entry, bundled by Vite.
//
// Why this file exists: build.py used to inline three hand-downloaded blobs from
// vendor/. Two of them cannot come from npm as-is — highlight.js ships no browser
// IIFE build, and mermaid 11's dist no longer defines a global. Importing them as
// ES modules here and letting Vite bundle to one IIFE fixes both, and pins the
// versions in package.json instead of in undated files nobody can date.
//
// The runtime (runtime/deck.js) reads them off `window`, so keep these three
// assignments — they are the contract, not a convenience.
import katex from 'katex'
import hljs from 'highlight.js'
import mermaid from 'mermaid'

window.katex = katex
window.hljs = hljs
window.mermaid = mermaid
