#!/usr/bin/env node
// 登壇 Dengtan — export a built deck to .pptx (one slide per image) or .pdf.
//
//   node export_deck.mjs <deck-dir> [--pptx out.pptx] [--pdf out.pdf]
//                        [--viewport 1920,1080] [--scale 2]
//
// Why image-per-slide and not editable shapes: our slides are arbitrary HTML —
// KaTeX spans, mermaid SVG, highlight.js token soup, CSS grid. Round-tripping
// that into native PowerPoint shapes would silently lose exactly the things the
// deck exists for. So the .pptx carries a full-bleed render per slide plus the
// speaker notes as real notes, which is what a colleague who insists on .pptx
// actually needs. The editable original stays the HTML.
//
// Screenshots come from chrome-headless-shell directly (same binary qa_smoke.py
// finds), so this adds no playwright dependency.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import PptxGenJS from 'pptxgenjs'

const HERE = path.dirname(new URL(import.meta.url).pathname)

// Browser discovery is delegated to qa_smoke.find_chromium() on purpose: it
// already knows this host's quirks (empty PLAYWRIGHT_BROWSERS_PATH, browsers
// under /root/.cache, chrome-headless-shell-linux64 vs chrome-linux). A second
// copy of that logic here drifted immediately the first time it was written.
function findChromium() {
  const out = execFileSync('python3', ['-c',
    'import qa_smoke; print(qa_smoke.find_chromium())'],
    { cwd: HERE, encoding: 'utf8' }).trim()
  if (!out || !existsSync(out)) throw new Error(`qa_smoke.find_chromium() gave no usable path: ${out}`)
  return out
}

// Slide count + per-slide notes come from the built index.html, not from a live
// browser: the file is the artifact, and parsing it keeps the export honest about
// what was actually built.
function readDeck(indexHtml) {
  const html = readFileSync(indexHtml, 'utf8')
  // Strip <script> blocks FIRST. The inlined runtime contains the literal
  // '<section class="slide"' inside its templates, and counting over the raw
  // body reports more slides than exist — the same trap build.py documents.
  const body = html.slice(html.indexOf('<body'))
                   .replace(/<script[\s\S]*?<\/script>/gi, '')
  const sections = body.split(/<section[^>]*\bclass="[^"]*\bslide\b/).slice(1)
  const notes = sections.map((chunk) => {
    const m = /<aside class="notes"[^>]*>([\s\S]*?)<\/aside>/.exec(chunk)
    if (!m) return ''
    return m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
  })
  const t = /<title>([\s\S]*?)<\/title>/.exec(html)
  return { count: sections.length, notes, title: t ? t[1].trim() : 'Deck' }
}

function shot(chrome, url, out, viewport, scale) {
  execFileSync(chrome, [
    '--no-sandbox', '--disable-gpu', '--hide-scrollbars',
    `--window-size=${viewport}`,
    `--force-device-scale-factor=${scale}`,
    '--virtual-time-budget=6000',
    `--screenshot=${out}`,
    url,
  ], { stdio: ['ignore', 'ignore', 'pipe'] })
  if (!existsSync(out)) throw new Error(`screenshot produced nothing: ${url}`)
}

// Flags may carry a value or stand alone (`--pdf` vs `--pdf out.pdf`), so a
// naive "next token is the value" parse silently eats the following flag.
function parseArgs(argv) {
  const out = { flags: {}, positional: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) { out.positional.push(a); continue }
    const next = argv[i + 1]
    if (next && !next.startsWith('--')) { out.flags[a] = next; i++ }
    else out.flags[a] = true
  }
  return out
}

async function main() {
  const argv = process.argv.slice(2)
  const { flags, positional } = parseArgs(argv)
  const deckArg = positional[0]
  if (!deckArg || flags['--help']) {
    console.error('usage: node export_deck.mjs <deck-dir> [--pptx [out.pptx]] [--pdf [out.pdf]] '
                + '[--viewport 1920,1080] [--scale 2]')
    process.exit(2)
  }
  const deckDir = path.resolve(deckArg)
  const indexHtml = path.join(deckDir, 'index.html')
  if (!existsSync(indexHtml)) {
    console.error(`no index.html in ${deckDir} — run build.py --deck ${deckDir} first`)
    process.exit(1)
  }

  const viewport = typeof flags['--viewport'] === 'string' ? flags['--viewport'] : '1920,1080'
  const scale = typeof flags['--scale'] === 'string' ? flags['--scale'] : '2'
  const [vw, vh] = viewport.split(',').map(Number)
  const wantPdf = '--pdf' in flags
  // .pptx is the default deliverable; `--pdf` alone means PDF only.
  const wantPptx = ('--pptx' in flags) || !wantPdf
  const named = (flag, ext) => path.resolve(typeof flags[flag] === 'string'
    ? flags[flag] : path.join(deckDir, path.basename(deckDir) + ext))
  const pptxOut = named('--pptx', '.pptx')
  const pdfOut = named('--pdf', '.pdf')

  const chrome = findChromium()
  const { count, notes, title } = readDeck(indexHtml)
  if (!count) { console.error('index.html contains no .slide sections'); process.exit(1) }
  const base = pathToFileURL(indexHtml).href
  console.log(`deck: ${title} — ${count} slides @ ${viewport} x${scale}`)

  if (wantPdf) {
    // Chrome's own print pipeline, so runtime/print.css decides pagination.
    execFileSync(chrome, ['--no-sandbox', '--disable-gpu', '--no-pdf-header-footer',
                          '--virtual-time-budget=9000',
                          `--print-to-pdf=${pdfOut}`, `${base}?export=1`],
                 { stdio: ['ignore', 'ignore', 'pipe'] })
    console.log(`wrote ${pdfOut}`)
  }

  const tmp = mkdtempSync(path.join(tmpdir(), 'dengtan-export-'))
  try {
    if (!wantPptx) return
    const pptx = new PptxGenJS()
    // 16:9 in inches; the image is placed full-bleed so the slide aspect must
    // match the screenshot aspect or PowerPoint will letterbox it.
    pptx.defineLayout({ name: 'DENGTAN', width: 13.333, height: 13.333 * vh / vw })
    pptx.layout = 'DENGTAN'
    pptx.title = title

    for (let i = 1; i <= count; i++) {
      const png = path.join(tmp, `slide-${String(i).padStart(3, '0')}.png`)
      shot(chrome, `${base}?export=1#${i}`, png, viewport, scale)
      const s = pptx.addSlide()
      s.addImage({ path: png, x: 0, y: 0, w: '100%', h: '100%' })
      if (notes[i - 1]) s.addNotes(notes[i - 1])
      process.stdout.write(`\r  captured ${i}/${count}`)
    }
    process.stdout.write('\n')
    await pptx.writeFile({ fileName: pptxOut })
    console.log(`wrote ${pptxOut}`)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

main().catch((e) => { console.error(`export failed: ${e.message}`); process.exit(1) })


